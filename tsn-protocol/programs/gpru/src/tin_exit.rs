//! Verify a hidden-head debit proof for a public TIN exit.
use crate::tin_debit::{
    check_mother, read_u64, scalar_u64, validate_tcap_root, validate_tip_root, Q,
};
use anchor_lang::prelude::*;
use groth16_solana::groth16::{Groth16Verifier, Groth16Verifyingkey};
use solana_program::hash::hashv;

pub const TIN_EXIT_PUBLIC_INPUTS: usize = 21;
pub const GPRU_TIN_EXIT_VERIFIER_SEED: &[u8] = b"gpru:tin-exit-verifier:v1";
const IC_POINTS: usize = TIN_EXIT_PUBLIC_INPUTS + 1;

#[account(zero_copy)]
pub struct GpruTinExitVerifierV1 {
    pub version: u16,
    pub authority: Pubkey,
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
    pub bump: u8,
    pub enabled: u8,
    pub alpha_g1: [u8; 64],
    pub beta_g2: [u8; 128],
    pub gamma_g2: [u8; 128],
    pub delta_g2: [u8; 128],
    pub ic: [[u8; 64]; IC_POINTS],
}

impl GpruTinExitVerifierV1 {
    pub const SPACE: usize = 8 + core::mem::size_of::<Self>();
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct HiddenHeadTinExitProofV1 {
    pub public_inputs: [[u8; 32]; TIN_EXIT_PUBLIC_INPUTS],
    pub proof_a: [u8; 64],
    pub proof_b: [u8; 128],
    pub proof_c: [u8; 64],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializeTinExitVerifierArgsV1 {
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
    pub alpha_g1: [u8; 64],
    pub beta_g2: [u8; 128],
    pub gamma_g2: [u8; 128],
    pub delta_g2: [u8; 128],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct WriteTinExitVerifierIcArgsV1 {
    pub start_index: u8,
    pub points: Vec<[u8; 64]>,
}

#[derive(Accounts)]
pub struct InitializeTinExitVerifierV1<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: canonical Mother Escrow and its signer are validated by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(
        init,
        payer = authority,
        space = GpruTinExitVerifierV1::SPACE,
        seeds = [GPRU_TIN_EXIT_VERIFIER_SEED],
        bump,
    )]
    pub verifier: AccountLoader<'info, GpruTinExitVerifierV1>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ConfigureTinExitVerifierV1<'info> {
    pub authority: Signer<'info>,
    /// CHECK: canonical Mother Escrow and its signer are validated by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(mut, seeds = [GPRU_TIN_EXIT_VERIFIER_SEED], bump = verifier.load()?.bump)]
    pub verifier: AccountLoader<'info, GpruTinExitVerifierV1>,
}

#[derive(Accounts)]
pub struct VerifyHiddenHeadTinExitV1<'info> {
    /// CHECK: canonical TIP root address, owner and bytes are validated by the handler.
    pub tip_route_root: UncheckedAccount<'info>,
    /// CHECK: canonical TCAP root address, owner and bytes are validated by the handler.
    pub tcap_commitment_root: UncheckedAccount<'info>,
    #[account(seeds = [GPRU_TIN_EXIT_VERIFIER_SEED], bump = verifier.load()?.bump)]
    pub verifier: AccountLoader<'info, GpruTinExitVerifierV1>,
}

#[error_code]
pub enum TinExitVerificationError {
    #[msg("TIN exit verifier unavailable or key mismatch")]
    Verifier,
    #[msg("Invalid TIN exit verifier authority")]
    Authority,
    #[msg("Invalid TIN exit circuit commitment")]
    Circuit,
    #[msg("Invalid TIN exit public statement or slot")]
    Statement,
    #[msg("Invalid TIN exit root account")]
    Root,
    #[msg("TIN exit Groth16 proof failed")]
    Proof,
}

pub fn tin_exit_circuit_commitment() -> [u8; 32] {
    hashv(&[
        b"TSN_GPRU_HIDDEN_HEAD_TIN_EXIT_V1\0",
        include_bytes!("../circuits/hidden_head_tin_exit_v1/main.circom"),
        include_bytes!("../circuits/hidden_head_tin_debit_v1/primitives.circom"),
    ])
    .to_bytes()
}

pub fn tin_exit_key_commitment(verifier: &GpruTinExitVerifierV1) -> [u8; 32] {
    hashv(&[
        b"GPRU_TIN_EXIT_VERIFYING_KEY_V1\0",
        &verifier.alpha_g1,
        &verifier.beta_g2,
        &verifier.gamma_g2,
        &verifier.delta_g2,
        bytemuck::cast_slice(&verifier.ic),
    ])
    .to_bytes()
}

pub fn initialize_tin_exit_verifier(
    ctx: Context<InitializeTinExitVerifierV1>,
    args: InitializeTinExitVerifierArgsV1,
) -> Result<()> {
    check_mother(&ctx.accounts.mother_escrow, &ctx.accounts.authority)
        .map_err(|_| error!(TinExitVerificationError::Authority))?;
    require!(
        args.circuit_commitment == tin_exit_circuit_commitment(),
        TinExitVerificationError::Circuit
    );
    require!(
        args.verifying_key_commitment != [0; 32]
            && args.alpha_g1 != [0; 64]
            && args.beta_g2 != [0; 128]
            && args.gamma_g2 != [0; 128]
            && args.delta_g2 != [0; 128],
        TinExitVerificationError::Verifier
    );
    let mut verifier = ctx.accounts.verifier.load_init()?;
    verifier.version = 1;
    verifier.authority = ctx.accounts.authority.key();
    verifier.bump = ctx.bumps.verifier;
    verifier.enabled = 0;
    verifier.circuit_commitment = args.circuit_commitment;
    verifier.verifying_key_commitment = args.verifying_key_commitment;
    verifier.alpha_g1 = args.alpha_g1;
    verifier.beta_g2 = args.beta_g2;
    verifier.gamma_g2 = args.gamma_g2;
    verifier.delta_g2 = args.delta_g2;
    for point in &mut verifier.ic {
        point.fill(0);
    }
    Ok(())
}

pub fn write_tin_exit_ic(
    ctx: Context<ConfigureTinExitVerifierV1>,
    args: WriteTinExitVerifierIcArgsV1,
) -> Result<()> {
    check_mother(&ctx.accounts.mother_escrow, &ctx.accounts.authority)
        .map_err(|_| error!(TinExitVerificationError::Authority))?;
    let mut verifier = ctx.accounts.verifier.load_mut()?;
    require_keys_eq!(
        verifier.authority,
        ctx.accounts.authority.key(),
        TinExitVerificationError::Authority
    );
    write_ic_points(&mut verifier, &args)
}

fn write_ic_points(
    verifier: &mut GpruTinExitVerifierV1,
    args: &WriteTinExitVerifierIcArgsV1,
) -> Result<()> {
    let start = usize::from(args.start_index);
    require!(
        verifier.version == 1
            && verifier.enabled == 0
            && !args.points.is_empty()
            && args.points.len() <= 4
            && start + args.points.len() <= IC_POINTS
            && args.points.iter().all(|point| *point != [0; 64]),
        TinExitVerificationError::Verifier
    );
    verifier.ic[start..start + args.points.len()].copy_from_slice(&args.points);
    Ok(())
}

pub fn enable_tin_exit_verifier(ctx: Context<ConfigureTinExitVerifierV1>) -> Result<()> {
    check_mother(&ctx.accounts.mother_escrow, &ctx.accounts.authority)
        .map_err(|_| error!(TinExitVerificationError::Authority))?;
    let mut verifier = ctx.accounts.verifier.load_mut()?;
    require_keys_eq!(
        verifier.authority,
        ctx.accounts.authority.key(),
        TinExitVerificationError::Authority
    );
    enable_complete_key(&mut verifier)
}

fn enable_complete_key(verifier: &mut GpruTinExitVerifierV1) -> Result<()> {
    require!(
        verifier.version == 1
            && verifier.enabled == 0
            && verifier.circuit_commitment == tin_exit_circuit_commitment()
            && verifier.ic.iter().all(|point| *point != [0; 64])
            && verifier.verifying_key_commitment == tin_exit_key_commitment(verifier),
        TinExitVerificationError::Verifier
    );
    verifier.enabled = 1;
    Ok(())
}

pub fn verify_tin_exit_proof(
    ctx: Context<VerifyHiddenHeadTinExitV1>,
    args: HiddenHeadTinExitProofV1,
) -> Result<()> {
    let verifier = ctx.accounts.verifier.load()?;
    require!(
        verifier.version == 1
            && verifier.enabled == 1
            && verifier.circuit_commitment == tin_exit_circuit_commitment()
            && verifier.verifying_key_commitment == tin_exit_key_commitment(&verifier),
        TinExitVerificationError::Verifier
    );
    let (root, sequence) = validate_tcap_root(&ctx.accounts.tcap_commitment_root)
        .map_err(|_| error!(TinExitVerificationError::Root))?;
    let tip_root = validate_tip_root(&ctx.accounts.tip_route_root)
        .map_err(|_| error!(TinExitVerificationError::Root))?;

    validate_exit_statement(
        &args.public_inputs,
        root,
        tip_root,
        sequence,
        Clock::get()?.slot,
    )?;

    let key = Groth16Verifyingkey {
        nr_pubinputs: TIN_EXIT_PUBLIC_INPUTS,
        vk_alpha_g1: verifier.alpha_g1,
        vk_beta_g2: verifier.beta_g2,
        vk_gamme_g2: verifier.gamma_g2,
        vk_delta_g2: verifier.delta_g2,
        vk_ic: &verifier.ic,
    };
    let mut proof = Groth16Verifier::<TIN_EXIT_PUBLIC_INPUTS>::new(
        &args.proof_a,
        &args.proof_b,
        &args.proof_c,
        &args.public_inputs,
        &key,
    )
    .map_err(|_| error!(TinExitVerificationError::Proof))?;
    proof
        .verify()
        .map_err(|_| error!(TinExitVerificationError::Proof))?;
    msg!("GPRU TIN exit proof verified");
    Ok(())
}

fn validate_exit_statement(
    inputs: &[[u8; 32]; TIN_EXIT_PUBLIC_INPUTS],
    tcap_root: [u8; 32],
    tip_root: [u8; 32],
    current_sequence: u64,
    slot: u64,
) -> Result<()> {
    require!(
        inputs.iter().all(|field| *field < Q)
            && inputs[0] == tcap_root
            && inputs[1] != tcap_root
            && inputs[1] != [0; 32]
            && inputs[2] == tip_root
            && inputs[3] == scalar_u64(current_sequence)
            && current_sequence < u64::MAX
            && [4, 9, 10, 11, 12, 13, 14, 15]
                .iter()
                .all(|index| inputs[*index] != [0; 32]),
        TinExitVerificationError::Statement
    );
    let read_number = |index: usize| {
        read_u64(&inputs[index]).map_err(|_| error!(TinExitVerificationError::Statement))
    };
    let asset = read_number(5)?;
    let start = read_number(6)?;
    let end = read_number(7)?;
    let amount = read_number(8)?;
    require!(
        (1..=u32::MAX as u64).contains(&asset) && amount > 0 && (start..=end).contains(&slot),
        TinExitVerificationError::Statement
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::{Discriminator, InstructionData};
    use bytemuck::Zeroable;

    #[test]
    fn exit_verifier_space_discriminator_and_proof_wire_are_distinct() {
        assert_eq!(GpruTinExitVerifierV1::SPACE, 1964);
        assert_ne!(
            GpruTinExitVerifierV1::DISCRIMINATOR,
            crate::GpruTinDebitVerifierV1::DISCRIMINATOR
        );
        assert_ne!(
            Pubkey::find_program_address(&[GPRU_TIN_EXIT_VERIFIER_SEED], &crate::ID).0,
            Pubkey::find_program_address(&[crate::GPRU_TIN_DEBIT_VERIFIER_SEED], &crate::ID).0
        );
        let args = HiddenHeadTinExitProofV1 {
            public_inputs: core::array::from_fn(|i| scalar_u64(i as u64 + 1)),
            proof_a: [22; 64],
            proof_b: [23; 128],
            proof_c: [24; 64],
        };
        assert_eq!(args.try_to_vec().unwrap().len(), 928);
        let data = crate::instruction::VerifyHiddenHeadTinExitV1 { args }.data();
        assert_eq!(data.len(), 936);
        assert_eq!(&data[8 + 8 * 32..8 + 9 * 32], &scalar_u64(9));
        assert_eq!(&data[8 + 21 * 32..8 + 21 * 32 + 64], &[22; 64]);
    }

    #[test]
    fn exit_key_enables_only_after_all_committed_points_are_written() {
        let mut verifier = GpruTinExitVerifierV1::zeroed();
        verifier.version = 1;
        verifier.circuit_commitment = tin_exit_circuit_commitment();
        verifier.alpha_g1 = [1; 64];
        verifier.beta_g2 = [2; 128];
        verifier.gamma_g2 = [3; 128];
        verifier.delta_g2 = [4; 128];
        let points = [[5; 64]; IC_POINTS];
        verifier.ic = points;
        verifier.verifying_key_commitment = tin_exit_key_commitment(&verifier);
        verifier.ic = [[0; 64]; IC_POINTS];
        assert!(enable_complete_key(&mut verifier).is_err());
        assert!(write_ic_points(
            &mut verifier,
            &WriteTinExitVerifierIcArgsV1 {
                start_index: 21,
                points: vec![[5; 64]; 2],
            }
        )
        .is_err());
        for (chunk, chunk_points) in points.chunks(4).enumerate() {
            write_ic_points(
                &mut verifier,
                &WriteTinExitVerifierIcArgsV1 {
                    start_index: (chunk * 4) as u8,
                    points: chunk_points.to_vec(),
                },
            )
            .unwrap();
        }
        verifier.ic[0] = [6; 64];
        assert!(enable_complete_key(&mut verifier).is_err());
        verifier.ic[0] = points[0];
        enable_complete_key(&mut verifier).unwrap();
        assert!(write_ic_points(
            &mut verifier,
            &WriteTinExitVerifierIcArgsV1 {
                start_index: 0,
                points: vec![[6; 64]],
            }
        )
        .is_err());
    }

    #[test]
    fn exit_statement_checks_roots_sequence_field_ranges_and_slots() {
        let mut inputs = [scalar_u64(1); TIN_EXIT_PUBLIC_INPUTS];
        inputs[0] = scalar_u64(10);
        inputs[1] = scalar_u64(11);
        inputs[2] = scalar_u64(12);
        inputs[3] = scalar_u64(13);
        inputs[6] = scalar_u64(100);
        inputs[7] = scalar_u64(101);
        let validate = |inputs: &[[u8; 32]; TIN_EXIT_PUBLIC_INPUTS], slot| {
            validate_exit_statement(inputs, scalar_u64(10), scalar_u64(12), 13, slot)
        };
        assert!(validate(&inputs, 100).is_ok());
        assert!(validate(&inputs, 101).is_ok());
        assert!(validate(&inputs, 99).is_err());
        assert!(validate(&inputs, 102).is_err());
        for (index, value) in [
            (0, scalar_u64(11)),
            (1, inputs[0]),
            (2, scalar_u64(11)),
            (3, scalar_u64(14)),
            (5, scalar_u64(u32::MAX as u64 + 1)),
            (6, scalar_u64(102)),
            (8, [0; 32]),
            (8, [1; 32]),
            (9, [0; 32]),
            (14, [0; 32]),
            (20, Q),
        ] {
            let mut corrupted = inputs;
            corrupted[index] = value;
            assert!(validate(&corrupted, 100).is_err(), "field {index}");
        }
    }
}
