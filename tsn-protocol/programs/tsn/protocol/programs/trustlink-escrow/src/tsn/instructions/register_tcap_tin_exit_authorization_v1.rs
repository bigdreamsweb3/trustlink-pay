//! Mother-authorized exit from a private TIN to a public token account.
use crate::tsn::{
    constants::{TSN_MOTHER_ESCROW_SEED, TSN_TCAP_AUTHORITY_SEED},
    errors::TsnError,
    instructions::register_tcap_credit_authorization_v2::GPRU_PROGRAM_ID,
    state::MotherEscrow,
};
use anchor_lang::{
    prelude::*,
    solana_program::{
        hash::hash,
        instruction::{AccountMeta, Instruction},
        program::invoke_signed,
    },
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct TsnHiddenHeadTinExitProofV1 {
    pub public_inputs: [[u8; 32]; 21],
    pub proof_a: [u8; 64],
    pub proof_b: [u8; 128],
    pub proof_c: [u8; 64],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct RegisterTcapTinExitAuthorizationV1Args {
    pub authorization_digest: [u8; 32],
    pub destination_owner: Pubkey,
    pub proof: TsnHiddenHeadTinExitProofV1,
}

#[derive(Accounts)]
pub struct RegisterTcapTinExitAuthorizationV1<'info> {
    pub authority: Signer<'info>,
    #[account(
        seeds = [TSN_MOTHER_ESCROW_SEED],
        bump = mother_escrow.bump,
        constraint = mother_escrow.authority == authority.key() @ TsnError::Unauthorized,
    )]
    pub mother_escrow: Box<Account<'info, MotherEscrow>>,
    /// CHECK: pin the governed TCAP executable.
    #[account(executable, address = tcap::ID @ TsnError::Unauthorized)]
    pub tcap_program: UncheckedAccount<'info>,
    /// CHECK: pin the TSNP executable used by TCAP in its authorization derivation.
    #[account(executable, address = crate::ID @ TsnError::Unauthorized)]
    pub tsn_program: UncheckedAccount<'info>,
    /// CHECK: TCAP validates the canonical config and pause state.
    pub config: UncheckedAccount<'info>,
    /// CHECK: TCAP validates the registered mint, asset and token program.
    pub asset_entry: UncheckedAccount<'info>,
    /// CHECK: TCAP validates and updates its canonical shared commitment root.
    #[account(mut)]
    pub commitment_root: UncheckedAccount<'info>,
    /// CHECK: TCAP validates and updates the reserve and its liabilities.
    #[account(mut)]
    pub reserve_state: UncheckedAccount<'info>,
    /// CHECK: derived below and signed only for this TCAP invocation.
    pub authorization_signer: UncheckedAccount<'info>,
    /// CHECK: GPRU authenticates the TIP root.
    pub tip_route_root: UncheckedAccount<'info>,
    /// CHECK: GPRU authenticates its exit verifier.
    pub tin_exit_verifier: UncheckedAccount<'info>,
    /// CHECK: TCAP binds the top-level instruction and owner Memo using this sysvar.
    #[account(address = anchor_lang::solana_program::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
    /// CHECK: pin GPRU before forwarding proof verification.
    #[account(executable, address = GPRU_PROGRAM_ID @ TsnError::Unauthorized)]
    pub gpru_program: UncheckedAccount<'info>,
    /// CHECK: TCAP validates the canonical public exit policy.
    pub governance_policy: UncheckedAccount<'info>,
    /// CHECK: TCAP validates and signs for the reserve authority PDA.
    pub reserve_authority: UncheckedAccount<'info>,
    /// CHECK: TCAP validates the canonical token vault and transfer amount.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: TCAP verifies canonical destination, owner and mint.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
    /// CHECK: TCAP authenticates the mint against the asset entry.
    pub mint: UncheckedAccount<'info>,
    /// CHECK: TCAP authenticates the executable SPL program.
    pub token_program: UncheckedAccount<'info>,
}

pub fn authorize_tin_exit(
    ctx: Context<RegisterTcapTinExitAuthorizationV1>,
    args: RegisterTcapTinExitAuthorizationV1Args,
) -> Result<()> {
    let accounts = ctx.accounts;
    let (expected, bump) = Pubkey::find_program_address(
        &[TSN_TCAP_AUTHORITY_SEED, &args.authorization_digest],
        &crate::ID,
    );
    require_keys_eq!(
        accounts.authorization_signer.key(),
        expected,
        TsnError::Unauthorized
    );

    let infos = [
        accounts.authority.to_account_info(),
        accounts.config.to_account_info(),
        accounts.commitment_root.to_account_info(),
        accounts.asset_entry.to_account_info(),
        accounts.reserve_state.to_account_info(),
        accounts.tsn_program.to_account_info(),
        accounts.authorization_signer.to_account_info(),
        accounts.tip_route_root.to_account_info(),
        accounts.tin_exit_verifier.to_account_info(),
        accounts.instructions.to_account_info(),
        accounts.gpru_program.to_account_info(),
        accounts.governance_policy.to_account_info(),
        accounts.reserve_authority.to_account_info(),
        accounts.vault.to_account_info(),
        accounts.destination.to_account_info(),
        accounts.mint.to_account_info(),
        accounts.token_program.to_account_info(),
        accounts.tcap_program.to_account_info(),
    ];
    let keys = std::array::from_fn(|index| *infos[index].key);
    let instruction = tcap_tin_exit_instruction(&keys, &args)?;
    invoke_signed(
        &instruction,
        &infos,
        &[&[TSN_TCAP_AUTHORITY_SEED, &args.authorization_digest, &[bump]]],
    )?;
    Ok(())
}

fn tcap_tin_exit_instruction(
    keys: &[Pubkey; 17],
    args: &RegisterTcapTinExitAuthorizationV1Args,
) -> Result<Instruction> {
    let mut data = hash(b"global:tin_exit_v1").to_bytes()[..8].to_vec();
    data.extend_from_slice(&args.try_to_vec()?);
    let accounts = keys
        .iter()
        .enumerate()
        .map(|(index, pubkey)| AccountMeta {
            pubkey: *pubkey,
            is_signer: index == 0 || index == 6,
            is_writable: [2, 4, 13, 14].contains(&index),
        })
        .collect();
    Ok(Instruction {
        program_id: tcap::ID,
        accounts,
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::{InstructionData, ToAccountMetas};

    #[test]
    fn exit_wire_preserves_authority_and_payout_privileges() {
        let keys: [Pubkey; 19] = std::array::from_fn(|_| Pubkey::new_unique());
        let outer = crate::accounts::RegisterTcapTinExitAuthorizationV1 {
            authority: keys[0],
            mother_escrow: keys[1],
            tcap_program: keys[2],
            tsn_program: keys[3],
            config: keys[4],
            asset_entry: keys[5],
            commitment_root: keys[6],
            reserve_state: keys[7],
            authorization_signer: keys[8],
            tip_route_root: keys[9],
            tin_exit_verifier: keys[10],
            instructions: keys[11],
            gpru_program: keys[12],
            governance_policy: keys[13],
            reserve_authority: keys[14],
            vault: keys[15],
            destination: keys[16],
            mint: keys[17],
            token_program: keys[18],
        }
        .to_account_metas(None);
        assert_eq!(outer.len(), keys.len());
        for (index, meta) in outer.iter().enumerate() {
            assert_eq!(meta.pubkey, keys[index]);
            assert_eq!(meta.is_signer, index == 0);
            assert_eq!(meta.is_writable, [6, 7, 15, 16].contains(&index));
        }

        let args = RegisterTcapTinExitAuthorizationV1Args {
            authorization_digest: [3; 32],
            destination_owner: Pubkey::new_unique(),
            proof: TsnHiddenHeadTinExitProofV1 {
                public_inputs: [[1; 32]; 21],
                proof_a: [2; 64],
                proof_b: [4; 128],
                proof_c: [5; 64],
            },
        };
        let outer_data = crate::instruction::TinExitV1 { args }.data();
        assert_eq!(outer_data.len(), 1000);
        assert_eq!(&outer_data[8..40], &args.authorization_digest);
        assert_eq!(&outer_data[40..72], args.destination_owner.as_ref());
        assert_eq!(&outer_data[72..], &args.proof.try_to_vec().unwrap());

        let cpi_indices = [0, 4, 6, 5, 7, 3, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
        let ix = tcap_tin_exit_instruction(&cpi_indices.map(|index| keys[index]), &args).unwrap();
        assert_eq!(ix.program_id, tcap::ID);
        assert_eq!(ix.data, outer_data);
        for (meta, index) in ix.accounts.iter().zip(cpi_indices) {
            assert_eq!(meta.pubkey, keys[index]);
            assert_eq!(meta.is_signer, index == 0 || index == 8);
            assert_eq!(meta.is_writable, [6, 7, 15, 16].contains(&index));
        }
    }
}
