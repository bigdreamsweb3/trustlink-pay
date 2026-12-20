//! GPRU V1 Anchor program for one-time DNA keys and TCAP balance-transition validation.

use anchor_lang::prelude::*;

pub mod channel_checkpoint;
pub use channel_checkpoint::{
    ChannelCheckpointProofV1, ConfigureChannelVerifierV1, GpruChannelVerifierV1,
    InitializeChannelVerifierArgsV1, InitializeChannelVerifierV1, VerifyChannelCheckpointV1,
    WriteChannelVerifierIcArgsV1,
};
pub(crate) use channel_checkpoint::{
    __client_accounts_configure_channel_verifier_v1, __client_accounts_initialize_channel_verifier_v1,
    __client_accounts_verify_channel_checkpoint_v1,
};
#[cfg(feature = "cpi")]
pub(crate) use channel_checkpoint::{
    __cpi_client_accounts_configure_channel_verifier_v1, __cpi_client_accounts_initialize_channel_verifier_v1,
    __cpi_client_accounts_verify_channel_checkpoint_v1,
};
pub mod hidden_head;
pub mod tin_debit;
pub use tin_debit::*;
pub mod tin_exit;
pub use tin_exit::*;
pub mod tcap_epoch;
pub use tcap_epoch::*;
#[path = "program.rs"]
pub mod gpru_ix;
#[cfg(not(target_os = "solana"))]
pub mod proofs;
pub mod stealth_keys;

#[cfg(not(target_os = "solana"))]
mod ffi;

/// Canonical Devnet program address. Its deployment keypair is local and
/// ignored by Git under `gpru-program-keys/`.
declare_id!("6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR");

#[derive(Accounts)]
pub struct VerifyDnaKeyProof<'info> {
    /// TIP's private TIN registry account. GPRU validates its owner, PDA,
    /// active route, and registered scan-key commitment before checking proof.
    /// CHECK: validated against TIP's deployed account layout in the handler.
    pub tip_registry: UncheckedAccount<'info>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct HiddenHeadProofArgsV2 {
    pub public_inputs: [[u8; 32]; hidden_head::HIDDEN_HEAD_PUBLIC_INPUTS],
    pub proof_a: [u8; 64],
    pub proof_b: [u8; 128],
    pub proof_c: [u8; 64],
    pub action_kind: u8,
    pub token_id: u32,
    pub amount_commitment: [u8;32],
    pub authorization_commitment: [u8; 32],
}

#[derive(Accounts)]
pub struct VerifyHiddenHeadTransitionV2<'info> {
    /// CHECK: validated against the TIP program's canonical shared route-root account.
    pub tip_route_root: UncheckedAccount<'info>,
    /// CHECK: validated against the canonical TCAP shared commitment-root account.
    pub tcap_commitment_root: UncheckedAccount<'info>,
    /// GPRU-owned, globally shared verifier configuration; it contains no user-specific data.
    #[account(seeds = [hidden_head::GPRU_HIDDEN_HEAD_VERIFIER_SEED], bump = verifier.bump)]
    pub verifier: Box<Account<'info, hidden_head::GpruHiddenHeadVerifierV2>>,
    /// CHECK: canonical instructions sysvar; GPRU binds the proof's memo commitment to the Memo instruction following the TSN call.
    pub instructions: UncheckedAccount<'info>,
    /// CHECK: canonical TCAP-owned funding root and layout validated by GPRU.
    pub funding_root: UncheckedAccount<'info>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializeHiddenHeadVerifierArgsV2 {
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
    pub alpha_g1: [u8; 64],
    pub beta_g2: [u8; 128],
    pub gamma_g2: [u8; 128],
    pub delta_g2: [u8; 128],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct WriteHiddenHeadVerifierIcArgsV2 {
    pub start_index: u8,
    pub points: Vec<[u8; 64]>,
}

#[derive(Accounts)]
pub struct ConfigureHiddenHeadVerifierV2<'info> {
    pub authority: Signer<'info>,
    /// CHECK: canonical TSN Mother Escrow and its authority are checked by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(mut, seeds = [hidden_head::GPRU_HIDDEN_HEAD_VERIFIER_SEED], bump = verifier.bump)]
    pub verifier: Box<Account<'info, hidden_head::GpruHiddenHeadVerifierV2>>,
}

#[derive(Accounts)]
#[instruction(args: InitializeHiddenHeadVerifierArgsV2)]
pub struct InitializeHiddenHeadVerifierV2<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: authenticated as the canonical TSN Mother Escrow account below.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(init, payer = authority, space = hidden_head::GpruHiddenHeadVerifierV2::SPACE, seeds = [hidden_head::GPRU_HIDDEN_HEAD_VERIFIER_SEED], bump)]
    pub verifier: Box<Account<'info, hidden_head::GpruHiddenHeadVerifierV2>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct MigrateHiddenHeadVerifierV2<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: canonical Mother Escrow and signer authority validated by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    /// CHECK: explicit one-time parsing of the old V1 account, never a runtime fallback.
    #[account(mut,seeds=[hidden_head::GPRU_HIDDEN_HEAD_VERIFIER_SEED],bump,owner=crate::ID)]
    pub verifier: UncheckedAccount<'info>,
    pub system_program: Program<'info,System>,
}

#[program]
pub mod tsn_gpru_proof_contract {
    use super::*;

    pub fn initialize_channel_verifier_v1(
        ctx: Context<InitializeChannelVerifierV1>,
        args: InitializeChannelVerifierArgsV1,
    ) -> Result<()> {
        channel_checkpoint::initialize(ctx, args)
    }

    pub fn write_channel_verifier_ic_v1(
        ctx: Context<ConfigureChannelVerifierV1>,
        args: WriteChannelVerifierIcArgsV1,
    ) -> Result<()> {
        channel_checkpoint::write_ic(ctx, args)
    }

    pub fn enable_channel_verifier_v1(ctx: Context<ConfigureChannelVerifierV1>) -> Result<()> {
        channel_checkpoint::enable(ctx)
    }

    /// Verify the exact public statement. TCAP binds it to custody accounts and payout.
    pub fn verify_channel_checkpoint_v1(
        ctx: Context<VerifyChannelCheckpointV1>,
        args: ChannelCheckpointProofV1,
    ) -> Result<()> {
        channel_checkpoint::verify(ctx, args)
    }

    pub fn verify_dna_key_proof_v1(
        ctx: Context<VerifyDnaKeyProof>,
        dna: [u8; 32],
        ephemeral_public_key: [u8; 32],
        one_time_public_key: [u8; 32],
        proof: gpru_ix::DnaKeyProofV1,
    ) -> Result<()> {
        gpru_ix::verify_dna_key_proof_v1(
            &ctx.accounts.tip_registry,
            dna,
            ephemeral_public_key,
            one_time_public_key,
            proof,
        )
    }

    /// Verify a zero-knowledge update of one hidden TIN head and a one-time
    /// nullifier against the public shared roots. This instruction does not
    /// accept a TIN/TIP registry account or expose a per-TIN sequence.
    pub fn verify_tin_credit_v1(
        ctx: Context<VerifyHiddenHeadTransitionV2>,
        args: HiddenHeadProofArgsV2,
    ) -> Result<()> {
        hidden_head::verify_transition(ctx, args)
    }

    pub fn initialize_tin_debit_verifier_v1(ctx: Context<InitializeTinDebitVerifierV1>, args: InitializeTinDebitVerifierArgsV1) -> Result<()> { tin_debit::initialize(ctx,args) }
    pub fn write_tin_debit_verifier_ic_v1(ctx: Context<ConfigureTinDebitVerifierV1>, args: WriteTinDebitVerifierIcArgsV1) -> Result<()> { tin_debit::write_ic(ctx,args) }
    pub fn enable_tin_debit_verifier_v1(ctx: Context<ConfigureTinDebitVerifierV1>) -> Result<()> { tin_debit::enable(ctx) }
    pub fn verify_hidden_head_tin_debit_v1(ctx: Context<VerifyHiddenHeadTinDebitV1>, args: HiddenHeadTinDebitProofV1) -> Result<()> { tin_debit::verify(ctx,args) }

    /// Create a disabled exit verifier under the canonical Mother authority.
    pub fn initialize_tin_exit_verifier_v1(
        ctx: Context<InitializeTinExitVerifierV1>,
        args: InitializeTinExitVerifierArgsV1,
    ) -> Result<()> {
        tin_exit::initialize_tin_exit_verifier(ctx, args)
    }

    pub fn write_tin_exit_verifier_ic_v1(
        ctx: Context<ConfigureTinExitVerifierV1>,
        args: WriteTinExitVerifierIcArgsV1,
    ) -> Result<()> {
        tin_exit::write_tin_exit_ic(ctx, args)
    }

    pub fn enable_tin_exit_verifier_v1(ctx: Context<ConfigureTinExitVerifierV1>) -> Result<()> {
        tin_exit::enable_tin_exit_verifier(ctx)
    }

    /// Verify only the exit proof, current roots and slot. TCAP must bind the
    /// verified statement to its authorization, payout accounts and Memo.
    pub fn verify_hidden_head_tin_exit_v1(
        ctx: Context<VerifyHiddenHeadTinExitV1>,
        args: HiddenHeadTinExitProofV1,
    ) -> Result<()> {
        tin_exit::verify_tin_exit_proof(ctx, args)
    }

    pub fn initialize_tcap_epoch_verifier_v1(ctx: Context<InitializeTcapEpochVerifierV1>, args: ConfigureTcapEpochVerifierArgsV1) -> Result<()> { tcap_epoch::initialize(ctx,args) }
    pub fn write_tcap_epoch_verifier_ic_v1(ctx: Context<ConfigureTcapEpochVerifierV1>, args: WriteTcapEpochVerifierIcArgsV1) -> Result<()> { tcap_epoch::write_ic(ctx,args) }
    pub fn enable_tcap_epoch_verifier_v1(ctx: Context<ConfigureTcapEpochVerifierV1>) -> Result<()> { tcap_epoch::enable(ctx) }
    pub fn verify_tcap_credit_epoch_v1(ctx: Context<VerifyTcapCreditEpochV1>, args: TcapEpochProofV1) -> Result<()> { tcap_epoch::verify(ctx,args) }

    /// Create the disabled verifier and install its fixed key header under Mother authority.
    /// IC points are uploaded in bounded transactions before commitment-checked enabling.
    /// This is a one-time protocol setup instruction; it stores only global
    /// verifier parameters and no TIN-specific state.
    pub fn initialize_tin_credit_verifier_v1(
        ctx: Context<InitializeHiddenHeadVerifierV2>,
        args: InitializeHiddenHeadVerifierArgsV2,
    ) -> Result<()> {
        hidden_head::initialize_verifier(ctx, args)
    }

    /// One-time Mother-authorized growth and key replacement for the funded-note circuit.
    pub fn migrate_tin_credit_verifier_v1(ctx: Context<MigrateHiddenHeadVerifierV2>, args: InitializeHiddenHeadVerifierArgsV2) -> Result<()> {
        hidden_head::migrate_verifier(ctx,args)
    }

    pub fn rekey_tin_credit_verifier_v1(ctx: Context<ConfigureHiddenHeadVerifierV2>, args: InitializeHiddenHeadVerifierArgsV2) -> Result<()> {
        hidden_head::rekey_verifier(ctx,args)
    }

    pub fn write_tin_credit_verifier_ic_v1(
        ctx: Context<ConfigureHiddenHeadVerifierV2>,
        args: WriteHiddenHeadVerifierIcArgsV2,
    ) -> Result<()> {
        hidden_head::write_verifier_ic(ctx, args)
    }

    pub fn enable_tin_credit_verifier_v1(
        ctx: Context<ConfigureHiddenHeadVerifierV2>,
    ) -> Result<()> {
        hidden_head::enable_verifier(ctx)
    }
}
