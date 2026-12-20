mod legacy;

pub use legacy::*;

pub mod credit_gpru_memo_v1;
pub mod debit_gpru_memo_v1;
pub use debit_gpru_memo_v1::*;
pub mod tin_exit;
pub use tin_exit::*;
pub mod activate_commitment_root_v1;
pub mod debit_tcap_gpru_tip_v2;
pub mod initialize_tcap_tip_liability_v2;
pub mod migrate_asset_entry_custody_graph_v2;
pub mod debit_tcap_balance_v1;
pub mod deposit_asset_v2;
pub mod deposit_permit;
pub mod deposit_private_funding_v1;
pub mod private_channel_checkpoint;
pub mod private_channel_funding;
pub mod initialize_private_funding_root_v1;
pub mod migrate_private_funding_root_v2;
pub use deposit_permit::{FundPrivateChannelWithPermitV1, TcapFundWithPermitV1};
pub(crate) use deposit_permit::{
    __client_accounts_fund_private_channel_with_permit_v1, __client_accounts_tcap_fund_with_permit_v1,
};
#[cfg(feature = "cpi")]
pub(crate) use deposit_permit::{
    __cpi_client_accounts_fund_private_channel_with_permit_v1, __cpi_client_accounts_tcap_fund_with_permit_v1,
};
pub use deposit_private_funding_v1::*;
pub use private_channel_checkpoint::{
    ApplyPrivateChannelCheckpointArgsV1, ApplyPrivateChannelCheckpointV1, ClosePrivateChannelMemosV1,
    PublishPrivateChannelMemosArgsV1, PublishPrivateChannelMemosV1,
};
pub(crate) use private_channel_checkpoint::{
    __client_accounts_apply_private_channel_checkpoint_v1, __client_accounts_close_private_channel_memos_v1,
    __client_accounts_publish_private_channel_memos_v1,
};
#[cfg(feature = "cpi")]
pub(crate) use private_channel_checkpoint::{
    __cpi_client_accounts_apply_private_channel_checkpoint_v1, __cpi_client_accounts_close_private_channel_memos_v1,
    __cpi_client_accounts_publish_private_channel_memos_v1,
};
pub use private_channel_funding::{FundPrivateChannelV1, InitializePrivateChannelArgsV1, InitializePrivateChannelV1};
pub(crate) use private_channel_funding::{__client_accounts_fund_private_channel_v1, __client_accounts_initialize_private_channel_v1};
#[cfg(feature = "cpi")]
pub(crate) use private_channel_funding::{__cpi_client_accounts_fund_private_channel_v1, __cpi_client_accounts_initialize_private_channel_v1};
pub use initialize_private_funding_root_v1::*;
pub use migrate_private_funding_root_v2::*;
pub mod deposit_with_funding_commitment_v2;
pub mod exit_tcap_liquidity_v1;
pub mod initialize_asset_registry_v1;
pub mod initialize_commitment_root_v1;
pub mod initialize_nullifier_registry_v1;
pub mod one_time_tip;
pub mod credit_one_time_tip;
pub mod credit_one_time_tip_transfer;
pub mod initialize_one_time_tip_liability;
pub mod migrate_tcap_config_layout_v1;
pub mod migrate_reserve_transfer_pending_v1;
pub mod migrate_tip_seal_v1;
pub mod repair_tip_seal_v1;
pub mod debit_tcap_exit_v1;
pub mod payout_tcap_exit_v1;
pub mod initialize_tcap_v1;

pub use credit_gpru_memo_v1::*;
pub use activate_commitment_root_v1::*;
pub use debit_tcap_gpru_tip_v2::*;
pub use initialize_tcap_tip_liability_v2::*;
pub use migrate_asset_entry_custody_graph_v2::*;
pub use debit_tcap_balance_v1::*;
pub use deposit_with_funding_commitment_v2::*;
pub use exit_tcap_liquidity_v1::*;
pub use credit_one_time_tip::*;
pub use credit_one_time_tip_transfer::*;
pub use initialize_one_time_tip_liability::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct DepositWithFundingCommitmentArgsV1 {
    pub amount: u64,
    pub settlement_mode: u8,
    pub destination_commitment: [u8; 32],
    pub funding_identifier: [u8; 32],
    pub authorization_nonce: u64,
    pub expires_at_slot: u64,
    pub fee_authorization_commitment: [u8; 32],
    pub salt: [u8; 32],
    pub domain_separator: [u8; 32],
    pub expected_funding_commitment: [u8; 32],
}
pub use deposit_asset_v2::*;
pub use initialize_asset_registry_v1::*;
pub use one_time_tip::*;
pub use migrate_tcap_config_layout_v1::*;
pub use migrate_reserve_transfer_pending_v1::*;
pub use migrate_tip_seal_v1::*;
pub use repair_tip_seal_v1::*;
pub use debit_tcap_exit_v1::*;
pub use payout_tcap_exit_v1::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct UpdateAssetStatusArgsV1 {
    pub status: crate::TcapAssetStatusV1,
    pub risk: crate::TcapRiskStateV1,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct InitializeCommitmentRootArgsV1 {
    pub empty_tree_root: [u8; 32],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct InitializeNullifierRegistryArgsV1 {
    pub domain_separator: [u8; 32],
}
use anchor_lang::prelude::*;
