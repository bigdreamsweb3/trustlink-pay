//! Verifying keys and proof validation for TCAP private channel checkpoints.

use crate::tin_debit::{check_mother, Q};
use anchor_lang::prelude::*;
use groth16_solana::groth16::{Groth16Verifier, Groth16Verifyingkey};
use solana_program::{
    alt_bn128::prelude::{alt_bn128_addition, alt_bn128_pairing},
    hash::hashv,
};

pub const GPRU_CHANNEL_VERIFIER_SEED: &[u8] = b"gpru:channel-vk:v1";
pub const CHANNEL_CHECKPOINT_PUBLIC_INPUTS: usize = 11;
const IC_POINTS: usize = CHANNEL_CHECKPOINT_PUBLIC_INPUTS + 1;
const KEY_DOMAIN: &[u8] = b"TSN_PC_VERIFYING_KEY_V1\0";

#[account]
pub struct GpruChannelVerifierV1 {
    pub version: u8,
    pub bump: u8,
    pub enabled: bool,
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
    pub alpha_g1: [u8; 64],
    pub beta_g2: [u8; 128],
    pub gamma_g2: [u8; 128],
    pub delta_g2: [u8; 128],
    pub ic: [[u8; 64]; IC_POINTS],
}

impl GpruChannelVerifierV1 {
    pub const SPACE: usize = 8 + 3 + 32 * 2 + 64 + 128 * 3 + 64 * IC_POINTS;

    fn key_commitment(&self) -> [u8; 32] {
        hashv(&[
            KEY_DOMAIN,
            &self.circuit_commitment,
            &self.alpha_g1,
            &self.beta_g2,
            &self.gamma_g2,
            &self.delta_g2,
            bytemuck::cast_slice(&self.ic),
        ])
        .to_bytes()
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializeChannelVerifierArgsV1 {
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
    pub alpha_g1: [u8; 64],
    pub beta_g2: [u8; 128],
    pub gamma_g2: [u8; 128],
    pub delta_g2: [u8; 128],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct WriteChannelVerifierIcArgsV1 {
    pub start_index: u8,
    pub points: Vec<[u8; 64]>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ChannelCheckpointProofV1 {
    pub proof_a: [u8; 64],
    pub proof_b: [u8; 128],
    pub proof_c: [u8; 64],
    // Scope, token ID, old root, new root, sequence, receipt digest,
    // funding root and count, withdrawal amount, destination high and low limbs.
    pub public_inputs: [[u8; 32]; CHANNEL_CHECKPOINT_PUBLIC_INPUTS],
}

#[derive(Accounts)]
#[instruction(args: InitializeChannelVerifierArgsV1)]
pub struct InitializeChannelVerifierV1<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: checked against the canonical TSNP Mother Escrow by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(
        init,
        payer = authority,
        space = GpruChannelVerifierV1::SPACE,
        seeds = [GPRU_CHANNEL_VERIFIER_SEED, args.verifying_key_commitment.as_ref()],
        bump,
    )]
    pub verifier: Box<Account<'info, GpruChannelVerifierV1>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ConfigureChannelVerifierV1<'info> {
    pub authority: Signer<'info>,
    /// CHECK: checked against the canonical TSNP Mother Escrow by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [GPRU_CHANNEL_VERIFIER_SEED, verifier.verifying_key_commitment.as_ref()],
        bump = verifier.bump,
    )]
    pub verifier: Box<Account<'info, GpruChannelVerifierV1>>,
}

#[derive(Accounts)]
pub struct VerifyChannelCheckpointV1<'info> {
    #[account(
        seeds = [GPRU_CHANNEL_VERIFIER_SEED, verifier.verifying_key_commitment.as_ref()],
        bump = verifier.bump,
    )]
    pub verifier: Box<Account<'info, GpruChannelVerifierV1>>,
}

#[error_code]
pub enum ChannelCheckpointVerificationError {
    #[msg("Invalid channel verifier authority")]
    Authority,
    #[msg("Channel verifier is disabled, immutable, or has an invalid commitment")]
    Verifier,
    #[msg("Invalid channel verifier curve point")]
    KeyPoint,
    #[msg("Invalid channel checkpoint public scalar encoding")]
    Statement,
    #[msg("Invalid channel checkpoint Groth16 proof")]
    Proof,
}

fn valid_g1(point: &[u8; 64]) -> bool {
    if point == &[0; 64] {
        return false;
    }
    let mut input = [0u8; 128];
    input[..64].copy_from_slice(point);
    // Adding the point at infinity checks the encoded point and must preserve it.
    alt_bn128_addition(&input).is_ok_and(|sum| sum.as_slice() == point)
}

fn validate_key_header(args: &InitializeChannelVerifierArgsV1) -> Result<()> {
    require!(
        args.circuit_commitment != [0; 32] && args.verifying_key_commitment != [0; 32],
        ChannelCheckpointVerificationError::Verifier
    );
    require!(
        valid_g1(&args.alpha_g1),
        ChannelCheckpointVerificationError::KeyPoint
    );

    let mut pairs = [0u8; 3 * 192];
    for (pair, point) in
        pairs
            .chunks_exact_mut(192)
            .zip([&args.beta_g2, &args.gamma_g2, &args.delta_g2])
    {
        require!(
            point != &[0; 128],
            ChannelCheckpointVerificationError::KeyPoint
        );
        pair[..64].copy_from_slice(&args.alpha_g1);
        pair[64..].copy_from_slice(point);
    }
    // Successful decoding checks that the G2 coordinates are valid points in
    // the pairing subgroup. The pairing product can be either true or false.
    alt_bn128_pairing(&pairs).map_err(|_| error!(ChannelCheckpointVerificationError::KeyPoint))?;
    Ok(())
}

pub(crate) fn initialize(
    ctx: Context<InitializeChannelVerifierV1>,
    args: InitializeChannelVerifierArgsV1,
) -> Result<()> {
    check_mother(&ctx.accounts.mother_escrow, &ctx.accounts.authority)
        .map_err(|_| error!(ChannelCheckpointVerificationError::Authority))?;
    validate_key_header(&args)?;
    let verifier = &mut ctx.accounts.verifier;
    verifier.version = 1;
    verifier.bump = ctx.bumps.verifier;
    verifier.enabled = false;
    verifier.circuit_commitment = args.circuit_commitment;
    verifier.verifying_key_commitment = args.verifying_key_commitment;
    verifier.alpha_g1 = args.alpha_g1;
    verifier.beta_g2 = args.beta_g2;
    verifier.gamma_g2 = args.gamma_g2;
    verifier.delta_g2 = args.delta_g2;
    verifier.ic = [[0; 64]; IC_POINTS];
    Ok(())
}

pub(crate) fn write_ic(
    ctx: Context<ConfigureChannelVerifierV1>,
    args: WriteChannelVerifierIcArgsV1,
) -> Result<()> {
    check_mother(&ctx.accounts.mother_escrow, &ctx.accounts.authority)
        .map_err(|_| error!(ChannelCheckpointVerificationError::Authority))?;
    write_ic_points(&mut ctx.accounts.verifier, &args)
}

fn write_ic_points(
    verifier: &mut GpruChannelVerifierV1,
    args: &WriteChannelVerifierIcArgsV1,
) -> Result<()> {
    let start = usize::from(args.start_index);
    let end = start + args.points.len();
    require!(
        verifier.version == 1
            && !verifier.enabled
            && (1..=4).contains(&args.points.len())
            && end <= IC_POINTS,
        ChannelCheckpointVerificationError::Verifier
    );
    require!(
        args.points.iter().all(valid_g1),
        ChannelCheckpointVerificationError::KeyPoint
    );
    verifier.ic[start..end].copy_from_slice(&args.points);
    Ok(())
}

pub(crate) fn enable(ctx: Context<ConfigureChannelVerifierV1>) -> Result<()> {
    check_mother(&ctx.accounts.mother_escrow, &ctx.accounts.authority)
        .map_err(|_| error!(ChannelCheckpointVerificationError::Authority))?;
    enable_complete_key(&mut ctx.accounts.verifier)
}

fn enable_complete_key(verifier: &mut GpruChannelVerifierV1) -> Result<()> {
    require!(
        verifier.version == 1
            && !verifier.enabled
            && verifier.ic.iter().all(|point| *point != [0; 64])
            && verifier.verifying_key_commitment == verifier.key_commitment(),
        ChannelCheckpointVerificationError::Verifier
    );
    verifier.enabled = true;
    Ok(())
}

pub(crate) fn verify(
    ctx: Context<VerifyChannelCheckpointV1>,
    args: ChannelCheckpointProofV1,
) -> Result<()> {
    verify_proof(&ctx.accounts.verifier, &args)
}

fn verify_proof(verifier: &GpruChannelVerifierV1, args: &ChannelCheckpointProofV1) -> Result<()> {
    require!(
        verifier.version == 1
            && verifier.enabled
            && verifier.verifying_key_commitment == verifier.key_commitment(),
        ChannelCheckpointVerificationError::Verifier
    );
    require!(
        args.public_inputs.iter().all(|field| *field < Q),
        ChannelCheckpointVerificationError::Statement
    );
    require!(
        args.proof_a != [0; 64] && args.proof_b != [0; 128] && args.proof_c != [0; 64],
        ChannelCheckpointVerificationError::Proof
    );
    let key = Groth16Verifyingkey {
        nr_pubinputs: CHANNEL_CHECKPOINT_PUBLIC_INPUTS,
        vk_alpha_g1: verifier.alpha_g1,
        vk_beta_g2: verifier.beta_g2,
        vk_gamme_g2: verifier.gamma_g2,
        vk_delta_g2: verifier.delta_g2,
        vk_ic: &verifier.ic,
    };
    let mut proof = Groth16Verifier::<CHANNEL_CHECKPOINT_PUBLIC_INPUTS>::new(
        &args.proof_a,
        &args.proof_b,
        &args.proof_c,
        &args.public_inputs,
        &key,
    )
    .map_err(|_| error!(ChannelCheckpointVerificationError::Proof))?;
    require!(
        proof
            .verify()
            .map_err(|_| error!(ChannelCheckpointVerificationError::Proof))?,
        ChannelCheckpointVerificationError::Proof
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::{Discriminator, InstructionData};

    fn generator_g1() -> [u8; 64] {
        let mut point = [0; 64];
        point[31] = 1;
        point[63] = 2;
        point
    }

    fn staged_verifier() -> GpruChannelVerifierV1 {
        GpruChannelVerifierV1 {
            version: 1,
            bump: 254,
            enabled: false,
            circuit_commitment: [5; 32],
            verifying_key_commitment: [0; 32],
            alpha_g1: generator_g1(),
            beta_g2: [6; 128],
            gamma_g2: [7; 128],
            delta_g2: [8; 128],
            ic: [[0; 64]; IC_POINTS],
        }
    }

    #[test]
    fn account_prefix_and_cpi_wire_match_the_tcap_contract() {
        let mut verifier = staged_verifier();
        verifier.verifying_key_commitment = [9; 32];
        verifier.enabled = true;
        let mut account = Vec::new();
        verifier.try_serialize(&mut account).unwrap();
        assert_eq!(account.len(), GpruChannelVerifierV1::SPACE);
        assert_eq!(account.len(), 1291);
        assert_eq!(&account[..8], GpruChannelVerifierV1::DISCRIMINATOR);
        assert_eq!(&account[8..11], &[1, 254, 1]);
        assert_eq!(&account[11..43], &[5; 32]);
        assert_eq!(&account[43..75], &[9; 32]);

        let args = ChannelCheckpointProofV1 {
            proof_a: [1; 64],
            proof_b: [2; 128],
            proof_c: [3; 64],
            public_inputs: [[4; 32]; CHANNEL_CHECKPOINT_PUBLIC_INPUTS],
        };
        let instruction = crate::instruction::VerifyChannelCheckpointV1 { args }.data();
        assert_eq!(instruction.len(), 616);
        assert_eq!(&instruction[8..72], &[1; 64]);
        assert_eq!(&instruction[72..200], &[2; 128]);
        assert_eq!(&instruction[200..264], &[3; 64]);
        assert_eq!(&instruction[264..], &[4; 352]);
    }

    #[test]
    fn upload_rejects_bad_curve_points_and_enables_only_the_pinned_complete_key() {
        let mut verifier = staged_verifier();
        verifier.ic.fill(generator_g1());
        verifier.verifying_key_commitment = verifier.key_commitment();
        verifier.ic.fill([0; 64]);
        assert!(enable_complete_key(&mut verifier).is_err());
        for start_index in [0, 4, 8] {
            write_ic_points(
                &mut verifier,
                &WriteChannelVerifierIcArgsV1 {
                    start_index,
                    points: vec![generator_g1(); 4],
                },
            )
            .unwrap();
        }
        let mut off_curve = generator_g1();
        off_curve[31] = 2;
        for bad_point in [[0; 64], off_curve] {
            assert!(write_ic_points(
                &mut verifier,
                &WriteChannelVerifierIcArgsV1 {
                    start_index: 0,
                    points: vec![bad_point],
                },
            )
            .is_err());
        }
        assert!(write_ic_points(
            &mut verifier,
            &WriteChannelVerifierIcArgsV1 {
                start_index: 11,
                points: vec![generator_g1(); 2],
            },
        )
        .is_err());
        verifier.circuit_commitment[31] ^= 1;
        assert!(enable_complete_key(&mut verifier).is_err());
        verifier.circuit_commitment[31] ^= 1;
        enable_complete_key(&mut verifier).unwrap();
        assert!(enable_complete_key(&mut verifier).is_err());
        assert!(write_ic_points(
            &mut verifier,
            &WriteChannelVerifierIcArgsV1 {
                start_index: 0,
                points: vec![generator_g1()],
            },
        )
        .is_err());
    }

    #[test]
    #[ignore = "requires an explicitly generated development checkpoint proof fixture"]
    fn checkpoint_proof_uses_solana_encoding_and_binds_every_public_input() {
        let path = std::env::var_os("TSN_GPRU_CHANNEL_PROOF_FIXTURE")
            .expect("set TSN_GPRU_CHANNEL_PROOF_FIXTURE");
        let bytes = std::fs::read(path).unwrap();
        assert_eq!(bytes.len(), 1888);
        let init = InitializeChannelVerifierArgsV1 {
            circuit_commitment: bytes[..32].try_into().unwrap(),
            verifying_key_commitment: bytes[32..64].try_into().unwrap(),
            alpha_g1: bytes[64..128].try_into().unwrap(),
            beta_g2: bytes[128..256].try_into().unwrap(),
            gamma_g2: bytes[256..384].try_into().unwrap(),
            delta_g2: bytes[384..512].try_into().unwrap(),
        };
        validate_key_header(&init).unwrap();
        let mut malformed = init.clone();
        malformed.beta_g2 = [0xff; 128];
        assert!(validate_key_header(&malformed).is_err());

        let mut verifier = staged_verifier();
        verifier.circuit_commitment = init.circuit_commitment;
        verifier.verifying_key_commitment = init.verifying_key_commitment;
        verifier.alpha_g1 = init.alpha_g1;
        verifier.beta_g2 = init.beta_g2;
        verifier.gamma_g2 = init.gamma_g2;
        verifier.delta_g2 = init.delta_g2;
        for start_index in [0, 4, 8] {
            let start = 512 + usize::from(start_index) * 64;
            let points = bytes[start..start + 4 * 64]
                .chunks_exact(64)
                .map(|point| point.try_into().unwrap())
                .collect();
            write_ic_points(
                &mut verifier,
                &WriteChannelVerifierIcArgsV1 {
                    start_index,
                    points,
                },
            )
            .unwrap();
        }

        let args = ChannelCheckpointProofV1::try_from_slice(&bytes[1280..]).unwrap();
        assert!(verify_proof(&verifier, &args).is_err());
        enable_complete_key(&mut verifier).unwrap();
        verify_proof(&verifier, &args).expect("honest checkpoint proof");
        for index in 0..CHANNEL_CHECKPOINT_PUBLIC_INPUTS {
            let mut modified = args.clone();
            modified.public_inputs[index][31] ^= 1;
            assert!(verify_proof(&verifier, &modified).is_err(), "input {index}");
        }
    }
}
