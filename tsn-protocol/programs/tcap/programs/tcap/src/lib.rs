use anchor_lang::prelude::*;

pub mod asset_governance;
pub mod authority;
pub mod error;
pub mod errors;
pub mod events;
pub mod funding;
pub mod funding_state;
pub mod private_funding;
pub mod private_epoch;
pub use private_epoch::*;

pub mod native_exit_backing;
pub use native_exit_backing::{InitializeTinExitBackingArgsV1, InitializeTinExitBackingV1};
pub(crate) use native_exit_backing::__client_accounts_initialize_tin_exit_backing_v1;
#[cfg(feature = "cpi")]
pub(crate) use native_exit_backing::__cpi_client_accounts_initialize_tin_exit_backing_v1;
pub mod instructions;
pub mod state;

pub use asset_governance::*;
pub use authority::*;
pub use errors::*;
pub use funding::*;
pub use funding_state::*;
pub use instructions::*;
pub use state::*;

declare_id!("tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF");

#[program]
pub mod tcap {
    use super::*;

    pub fn tin_debit_v1(ctx: Context<DebitGpruMemoV1>, args: DebitGpruMemoV1Args) -> Result<()> { instructions::debit_gpru_memo_v1::handler(ctx,args) }

    pub fn initialize_tin_exit_backing_v1(ctx: Context<InitializeTinExitBackingV1>, args: InitializeTinExitBackingArgsV1) -> Result<()> {
        native_exit_backing::initialize(ctx, args)
    }

    pub fn tin_exit_v1(ctx: Context<TinExitV1>, args: TinExitArgsV1) -> Result<()> {
        instructions::tin_exit::handler(ctx, args)
    }


    pub fn account_credit_epoch_v1(ctx: Context<AccountCreditEpochV1>, args: AccountCreditEpochArgsV1) -> Result<()> { private_epoch::account_epoch(ctx,args) }

    pub fn initialize_private_channel_v1(
        ctx: Context<InitializePrivateChannelV1>,
        args: InitializePrivateChannelArgsV1,
    ) -> Result<()> {
        instructions::private_channel_funding::initialize(ctx, args)
    }

    pub fn fund_private_channel_v1(
        ctx: Context<FundPrivateChannelV1>,
        amount: u64,
        note_commitment: [u8; 32],
    ) -> Result<()> {
        instructions::private_channel_funding::fund(ctx, amount, note_commitment)
    }

    pub fn tcap_fund_channel_with_permit_v1(
        ctx: Context<FundPrivateChannelWithPermitV1>,
        amount: u64,
        note_commitment: [u8; 32],
        expires_at: u64,
    ) -> Result<()> {
        instructions::deposit_permit::fund_channel_with_permit(ctx, amount, note_commitment, expires_at)
    }

    pub fn fund_private_channel_with_permit_v1(
        ctx: Context<FundPrivateChannelWithPermitV1>,
        amount: u64,
        note_commitment: [u8; 32],
        expires_at: u64,
    ) -> Result<()> {
        instructions::deposit_permit::fund_channel_with_permit(ctx, amount, note_commitment, expires_at)
    }

    pub fn publish_private_channel_memos_v1(
        ctx: Context<PublishPrivateChannelMemosV1>,
        args: PublishPrivateChannelMemosArgsV1,
    ) -> Result<()> {
        instructions::private_channel_checkpoint::publish_memos(ctx, args)
    }

    pub fn close_private_channel_memos_v1(_ctx: Context<ClosePrivateChannelMemosV1>) -> Result<()> {
        Ok(())
    }

    pub fn apply_private_channel_checkpoint_v1(
        ctx: Context<ApplyPrivateChannelCheckpointV1>,
        args: ApplyPrivateChannelCheckpointArgsV1,
    ) -> Result<()> {
        instructions::private_channel_checkpoint::apply_checkpoint(ctx, args)
    }

    pub fn initialize_tcap_v1(
        ctx: Context<InitializeTcapV1>,
        args: InitializeTcapArgsV1,
    ) -> Result<()> {
        instructions::initialize_tcap_v1(ctx, args)
    }

    pub fn initialize_one_time_tip(
        ctx: Context<InitializeOneTimeTip>,
        args: InitializeOneTimeTipArgs,
    ) -> Result<()> {
        instructions::one_time_tip::initialize(ctx, args)
    }

    pub fn consume_one_time_tip(
        ctx: Context<ConsumeOneTimeTip>,
        args: ConsumeOneTimeTipArgs,
    ) -> Result<()> {
        instructions::one_time_tip::consume_authorized(ctx, args)
    }

    pub fn credit_one_time_tip(
        ctx: Context<CreditOneTimeTip>,
        authorization_digest: [u8; 32],
        previous_commitment: [u8; 32],
        new_commitment: [u8; 32],
        policy_commitment: [u8; 32],
        nonce: [u8; 32],
        sequence: u64,
        token_id: u32,
        amount: u64,
        valid_after_slot: u64,
        expires_at_slot: u64,
        sealed: [u8; 48],
        seal_commitment: [u8; 32],
    ) -> Result<()> {
        instructions::credit_one_time_tip::handler(
            ctx,
            authorization_digest,
            previous_commitment,
            new_commitment,
            policy_commitment,
            nonce,
            sequence,
            token_id,
            amount,
            valid_after_slot,
            expires_at_slot,
            sealed,
            seal_commitment,
        )
    }

    /// Private TIP-to-TIP credit. It never consumes public funding pending;
    /// the matching source debit has already reduced the reserve liability.
    pub fn credit_one_time_tip_transfer(
        ctx: Context<CreditOneTimeTipTransfer>,
        args: CreditOneTimeTipTransferArgs,
    ) -> Result<()> {
        instructions::credit_one_time_tip_transfer::handler(ctx, args)
    }

    pub fn initialize_one_time_tip_liability(
        ctx: Context<InitializeOneTimeTipLiability>,
        args: InitializeOneTimeTipLiabilityArgs,
    ) -> Result<()> {
        instructions::initialize_one_time_tip_liability::handler(ctx, args)
    }


    pub fn debit_tcap_balance_v1(
        ctx: Context<DebitTcapBalanceV1>,
        args: DebitTcapBalanceV1Args,
    ) -> Result<()> {
        instructions::debit_tcap_balance_v1::handler(ctx, args)
    }

    pub fn tcap_exit_prepare_v1(ctx: Context<DebitTcapExitV1>, args: DebitTcapExitArgsV1) -> Result<()> {
        instructions::debit_tcap_exit_v1::handler(ctx, args)
    }

    pub fn tcap_exit_v1(ctx: Context<PayoutTcapExitV1>, args: PayoutTcapExitArgsV1) -> Result<()> {
        instructions::payout_tcap_exit_v1::handler(ctx, args)
    }

    pub fn exit_tcap_liquidity_v1(
        ctx: Context<ExitTcapLiquidityV1>,
        args: ExitTcapLiquidityV1Args,
    ) -> Result<()> {
        instructions::exit_tcap_liquidity_v1::handler(ctx, args)
    }

    pub fn initialize_asset_registry_v1(ctx: Context<InitializeAssetRegistryV1>) -> Result<()> {
        instructions::initialize_asset_registry_v1::handler(ctx)
    }

    pub fn migrate_reserve_transfer_pending_v1(
        ctx: Context<MigrateReserveTransferPendingV1>,
    ) -> Result<()> {
        instructions::migrate_reserve_transfer_pending_v1::handler(ctx)
    }

    pub fn migrate_tip_seal_v1(ctx: Context<MigrateTipSealV1>) -> Result<()> {
        instructions::migrate_tip_seal_v1::handler(ctx)
    }

    pub fn repair_tip_seal_v1(ctx: Context<RepairTipSealV1>) -> Result<()> {
        instructions::repair_tip_seal_v1::handler(ctx)
    }

    pub fn raise_minimum_instruction_version_v1(
        ctx: Context<RaiseMinimumInstructionVersionV2>,
    ) -> Result<()> {
        asset_governance::raise_minimum_instruction_version_v1(ctx)
    }

    pub fn register_governed_asset_v1(
        ctx: Context<RegisterGovernedAssetV2>,
        args: RegisterGovernedAssetArgsV2,
    ) -> Result<()> {
        asset_governance::register_governed_asset_v1(ctx, args)
    }

    pub fn migrate_legacy_asset_policy_v1(
        ctx: Context<MigrateLegacyAssetPolicyV2>,
        args: MigrateLegacyAssetPolicyArgsV2,
    ) -> Result<()> {
        asset_governance::migrate_legacy_asset_policy_v1(ctx, args)
    }

    pub fn set_asset_approval_v1(
        ctx: Context<GovernAssetV2>,
        new_status: TcapAssetApprovalStatusV2,
    ) -> Result<()> {
        asset_governance::set_asset_approval_v1(ctx, new_status)
    }

    pub fn set_asset_settlement_policy_v1(
        ctx: Context<GovernAssetV2>,
        settlements_enabled: bool,
        public_exit_enabled: bool,
        confidential_settlement_enabled: bool,
    ) -> Result<()> {
        asset_governance::set_asset_settlement_policy_v1(
            ctx,
            settlements_enabled,
            public_exit_enabled,
            confidential_settlement_enabled,
        )
    }

    pub fn initialize_governed_reserve_v1(
        ctx: Context<InitializeGovernedReserveV2>,
    ) -> Result<()> {
        asset_governance::initialize_governed_reserve_v1(ctx)
    }

    pub fn initialize_governed_vault_v1(
        ctx: Context<InitializeGovernedVaultV2>,
    ) -> Result<()> {
        asset_governance::initialize_governed_vault_v1(ctx)
    }

    pub fn sync_governed_asset_infrastructure_v1(
        ctx: Context<SyncGovernedAssetInfrastructureV2>,
    ) -> Result<()> {
        asset_governance::sync_governed_asset_infrastructure_v1(ctx)
    }

    pub fn set_governed_deposit_policy_v1(
        ctx: Context<SetGovernedDepositPolicyV2>,
        enabled: bool,
    ) -> Result<()> {
        asset_governance::set_governed_deposit_policy_v1(ctx, enabled)
    }

    pub fn set_asset_operational_status_v1(
        ctx: Context<ManageOperationalAssetV2>,
        new_status: TcapAssetOperationalStatusV2,
    ) -> Result<()> {
        asset_governance::set_asset_operational_status_v1(ctx, new_status)
    }

    pub fn revoke_asset_approval_v1(
        ctx: Context<ManageOperationalAssetV2>,
    ) -> Result<()> {
        asset_governance::revoke_asset_approval_v1(ctx)
    }

    pub fn initialize_nullifier_registry_v1(
        ctx: Context<InitializeNullifierRegistryV1>,
        domain_separator: [u8; 32],
    ) -> Result<()> {
        instructions::initialize_nullifier_registry_v1(ctx, domain_separator)
    }

    pub fn initialize_commitment_root_v1(
        ctx: Context<InitializeCommitmentRootV1>,
        empty_tree_root: [u8; 32],
    ) -> Result<()> {
        instructions::initialize_commitment_root_v1(ctx, empty_tree_root)
    }

    pub fn activate_commitment_root_v1(
        ctx: Context<ActivateCommitmentRootV1>,
    ) -> Result<()> {
        instructions::activate_commitment_root_v1::handler(ctx)
    }

    pub fn migrate_tcap_config_layout_v1(
        ctx: Context<MigrateTcapConfigLayoutV1>,
    ) -> Result<()> {
        instructions::migrate_tcap_config_layout_v1::handler(ctx)
    }

    pub fn register_tsn_authorization_v1(
        ctx: Context<RegisterTsnAuthorizationV1>,
        authorization: TsnSettlementAuthorizationV1,
    ) -> Result<()> {
        instructions::register_tsn_authorization_v1(ctx, authorization)
    }

    /// GPRU-validated encrypted memo credit with a shared atomic TCAP replay root.
    pub fn tin_credit_v1(
        ctx: Context<CreditGpruMemoV2>,
        args: CreditGpruMemoV2Args,
    ) -> Result<()> {
        instructions::credit_gpru_memo_v1::handler(ctx, args)
    }

    pub fn initialize_tcap_tip_liability_v1(
        ctx: Context<InitializeTcapTipLiabilityV2>,
        args: InitializeTcapTipLiabilityV2Args,
    ) -> Result<()> {
        instructions::initialize_tcap_tip_liability_v2::handler(ctx, args)
    }

    pub fn migrate_asset_entry_custody_graph_v1(
        ctx: Context<MigrateAssetEntryCustodyGraphV2>,
    ) -> Result<()> {
        instructions::migrate_asset_entry_custody_graph_v2::handler(ctx)
    }

    pub fn debit_tcap_tip_balance_v1(
        ctx: Context<DebitTcapGpruTipV2>,
        args: DebitTcapGpruTipV2Args,
    ) -> Result<()> {
        instructions::debit_tcap_gpru_tip_v2::handler(ctx, args)
    }

    /// Commit a funded private note atomically with the exact wallet-authorized reserve deposit.
    pub fn tcap_fund_v1(ctx: Context<DepositPrivateFundingV1>, amount: u64, note_commitment: [u8;32]) -> Result<()> {
        instructions::deposit_private_funding_v1::handler(ctx,amount,note_commitment)
    }

    pub fn tcap_fund_with_permit_v1(
        ctx: Context<TcapFundWithPermitV1>,
        amount: u64,
        note_commitment: [u8; 32],
        expires_at: u64,
    ) -> Result<()> {
        instructions::deposit_permit::fund_native_with_permit(ctx, amount, note_commitment, expires_at)
    }

    /// Governance-only first initialization; no root replacement or reset is supported.
    pub fn initialize_private_funding_root_v1(ctx: Context<InitializePrivateFundingRootV1>) -> Result<()> {
        instructions::initialize_private_funding_root_v1::handler(ctx)
    }

    pub fn migrate_funding_root_history_v1(ctx: Context<MigratePrivateFundingRootV2>) -> Result<()> {
        instructions::migrate_private_funding_root_v2::handler(ctx)
    }

    pub fn deposit_reserve_asset_v1(ctx: Context<DepositAssetV2>, amount: u64) -> Result<()> {
        instructions::deposit_asset_v2::handler(ctx, amount)
    }

    pub fn deposit_asset_commitment_v1(
        ctx: Context<DepositWithFundingCommitmentV2>,
        args: DepositWithFundingCommitmentArgsV2,
    ) -> Result<()> {
        instructions::deposit_with_funding_commitment_v2::handler(ctx, args)
    }

}
