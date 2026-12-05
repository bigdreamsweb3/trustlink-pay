//! Per-reserve native backing carried in an authenticated extension of the reserve.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::hash;
use anchor_spl::token_interface::TokenAccount;

use crate::{
    authority::{TCAP_ASSET_ENTRY_SEED, TCAP_COMMITMENT_ROOT_SEED, TCAP_FUNDING_ROOT_SEED,
        TCAP_GLOBAL_CONFIG_SEED, TCAP_RESERVE_STATE_SEED},
    error::TcapError,
    private_epoch::require_mother,
    private_funding::TcapFundingMerkleRootV1,
    state::{TcapAssetEntryV1, TcapCommitmentRootStateV1, TcapGlobalConfigV1, TcapReserveStateV1},
};

const BACKING_TAG: &[u8; 8] = b"TCAPEXT1";
pub const TRACKED_RESERVE_SPACE: usize = TcapReserveStateV1::SPACE + 8 + 24 + 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TinExitBackingV1 {
    pub native_pending: u64,
    pub native_settled: u64,
    pub epoch_payouts: u64,
    pub reconciliation_hash: [u8; 32],
}

impl TinExitBackingV1 {
    fn validate(&self, reserve: &TcapReserveStateV1) -> Result<()> {
        require!(
            self.reconciliation_hash != [0; 32]
                && self.native_pending <= reserve.pending_liabilities
                && self.native_settled <= reserve.settled_confidential_liabilities,
            TcapError::InvalidReserveLiability
        );
        self.native_pending
            .checked_add(self.epoch_payouts)
            .ok_or(TcapError::ArithmeticOverflow)?;
        Ok(())
    }

    fn fund(mut self, amount: u64) -> Result<Self> {
        self.native_pending = self.native_pending
            .checked_add(amount)
            .ok_or(TcapError::ArithmeticOverflow)?;
        // Bound the gross epoch sum even when pending payouts permit new deposits.
        self.native_pending
            .checked_add(self.epoch_payouts)
            .ok_or(TcapError::ArithmeticOverflow)?;
        Ok(self)
    }

    fn exit(mut self, amount: u64) -> Result<(Self, u64)> {
        require!(amount > 0, TcapError::InvalidDepositAmount);
        let settled_spent = amount.min(self.native_settled);
        let pending_spent = amount - settled_spent;
        self.native_settled -= settled_spent;
        self.native_pending = self.native_pending
            .checked_sub(pending_spent)
            .ok_or(TcapError::InvalidReserveLiability)?;
        self.epoch_payouts = self.epoch_payouts
            .checked_add(pending_spent)
            .ok_or(TcapError::ArithmeticOverflow)?;
        Ok((self, pending_spent))
    }

    fn account_epoch(mut self, gross: u64) -> Result<(Self, u64)> {
        let net = gross.checked_sub(self.epoch_payouts).ok_or(TcapError::InvalidReserveLiability)?;
        self.native_pending = self.native_pending
            .checked_sub(net)
            .ok_or(TcapError::InvalidReserveLiability)?;
        self.native_settled = self.native_settled
            .checked_add(net)
            .ok_or(TcapError::ArithmeticOverflow)?;
        self.epoch_payouts = 0;
        Ok((self, net))
    }
}

pub(crate) fn read_tin_exit_backing(reserve: &Account<TcapReserveStateV1>) -> Result<Option<TinExitBackingV1>> {
    let info = reserve.to_account_info();
    let data = info.try_borrow_data()?;
    if data.len() == TcapReserveStateV1::SPACE {
        return Ok(None);
    }
    require_eq!(data.len(), TRACKED_RESERVE_SPACE, TcapError::InvalidReserve);
    let tail = &data[TcapReserveStateV1::SPACE..];
    require!(&tail[..8] == BACKING_TAG, TcapError::InvalidReserve);
    let backing = TinExitBackingV1 {
        native_pending: u64::from_le_bytes(tail[8..16].try_into().unwrap()),
        native_settled: u64::from_le_bytes(tail[16..24].try_into().unwrap()),
        epoch_payouts: u64::from_le_bytes(tail[24..32].try_into().unwrap()),
        reconciliation_hash: tail[32..64].try_into().unwrap(),
    };
    backing.validate(reserve)?;
    Ok(Some(backing))
}

pub fn write_tin_exit_backing(reserve_info: &AccountInfo, backing: TinExitBackingV1) -> Result<()> {
    require_keys_eq!(*reserve_info.owner, crate::ID, TcapError::InvalidReserve);
    let mut data = reserve_info.try_borrow_mut_data()?;
    require_eq!(data.len(), TRACKED_RESERVE_SPACE, TcapError::InvalidReserve);
    let tail = &mut data[TcapReserveStateV1::SPACE..];
    tail[..8].copy_from_slice(BACKING_TAG);
    tail[8..16].copy_from_slice(&backing.native_pending.to_le_bytes());
    tail[16..24].copy_from_slice(&backing.native_settled.to_le_bytes());
    tail[24..32].copy_from_slice(&backing.epoch_payouts.to_le_bytes());
    tail[32..64].copy_from_slice(&backing.reconciliation_hash);
    Ok(())
}

pub fn plan_tin_exit_backing(reserve: &Account<TcapReserveStateV1>, amount: u64) -> Result<(TinExitBackingV1, u64)> {
    require!(reserve.actual_assets >= reserve.total_liabilities().ok_or(TcapError::ArithmeticOverflow)?,
        TcapError::InvalidReserveLiability);
    read_tin_exit_backing(reserve)?
        .ok_or(TcapError::InvalidReserveLiability)?
        .exit(amount)
}

pub(crate) fn plan_native_funding(reserve: &Account<TcapReserveStateV1>, amount: u64) -> Result<Option<TinExitBackingV1>> {
    read_tin_exit_backing(reserve)?.map(|backing| backing.fund(amount)).transpose()
}

pub(crate) fn plan_native_accounting(reserve: &Account<TcapReserveStateV1>, gross: u64) -> Result<(Option<TinExitBackingV1>, u64)> {
    match read_tin_exit_backing(reserve)? {
        Some(account) => {
            let (next, net) = account.account_epoch(gross)?;
            Ok((Some(next), net))
        }
        None => Ok((None, gross)),
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializeTinExitBackingArgsV1 {
    pub expected_reserve_hash: [u8; 32],
    pub expected_root: [u8; 32],
    pub expected_root_sequence: u64,
    pub expected_funding_root: [u8; 32],
    pub expected_funding_leaf_count: u64,
    pub expected_epoch: u64,
    pub native_pending: u64,
    pub native_settled: u64,
    pub outstanding_legacy_withdrawals: u64,
    pub reconciliation_hash: [u8; 32],
}

#[derive(Accounts)]
pub struct InitializeTinExitBackingV1<'info> {
    #[account(mut, address = config.governance_authority @ TcapError::InvalidAuthority)]
    pub governance: Signer<'info>,
    pub mother_authority: Signer<'info>,
    /// CHECK: The approved TSNP program's Mother Escrow and authority are checked by the handler.
    pub mother_escrow: UncheckedAccount<'info>,
    #[account(seeds = [TCAP_GLOBAL_CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, TcapGlobalConfigV1>>,
    #[account(
        seeds = [TCAP_ASSET_ENTRY_SEED, config.asset_registry.as_ref(), asset_entry.asset.token_program.as_ref(), asset_entry.asset.mint.as_ref()],
        bump = asset_entry.bump,
        constraint = asset_entry.registry == config.asset_registry @ TcapError::WrongAsset,
    )]
    pub asset_entry: Box<Account<'info, TcapAssetEntryV1>>,
    #[account(
        mut,
        seeds = [TCAP_RESERVE_STATE_SEED, asset_entry.key().as_ref()],
        bump = reserve_state.bump,
        address = asset_entry.reserve_state @ TcapError::InvalidReserve,
        constraint = reserve_state.asset_entry == asset_entry.key() @ TcapError::InvalidReserve,
        constraint = reserve_state.future_vault == asset_entry.future_vault @ TcapError::InvalidReserve,
        constraint = reserve_state.reserve_authority == asset_entry.reserve_authority @ TcapError::InvalidReserve,
    )]
    pub reserve_state: Box<Account<'info, TcapReserveStateV1>>,
    #[account(seeds = [TCAP_COMMITMENT_ROOT_SEED], bump = commitment_root.bump,
        address = config.commitment_root_state @ TcapError::WrongTcapRoot)]
    pub commitment_root: Box<Account<'info, TcapCommitmentRootStateV1>>,
    #[account(seeds = [TCAP_FUNDING_ROOT_SEED], bump = funding_root.bump)]
    pub funding_root: Box<Account<'info, TcapFundingMerkleRootV1>>,
    #[account(
        address = asset_entry.future_vault @ TcapError::InvalidReserve,
        constraint = vault.mint == asset_entry.asset.mint @ TcapError::WrongAsset,
        constraint = vault.owner == asset_entry.reserve_authority @ TcapError::InvalidReserve,
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub system_program: Program<'info, System>,
}

pub fn initialize(ctx: Context<InitializeTinExitBackingV1>, args: InitializeTinExitBackingArgsV1) -> Result<()> {
    let accounts = ctx.accounts;
    require_mother(&accounts.mother_escrow, &accounts.mother_authority, accounts.config.approved_tsn_program)?;
    accounts.funding_root.validate()?;
    let reserve = &mut accounts.reserve_state;
    let reserve_info = reserve.to_account_info();
    require_eq!(reserve_info.data_len(), TcapReserveStateV1::SPACE, TcapError::InvalidReserve);
    require!({
        let prefix = reserve_info.try_borrow_data()?;
        hash(&prefix).to_bytes() == args.expected_reserve_hash
    }, TcapError::InvalidReserve);
    require!(
        args.expected_root == accounts.commitment_root.current_root
            && args.expected_root_sequence == accounts.commitment_root.sequence
            && args.expected_funding_root == accounts.funding_root.current_root
            && args.expected_funding_leaf_count == accounts.funding_root.leaf_count
            && args.expected_epoch == reserve.accounting_epoch,
        TcapError::WrongTcapRoot
    );
    require_keys_eq!(*accounts.vault.to_account_info().owner, accounts.asset_entry.asset.token_program,
        TcapError::InvalidTokenProgram);
    require_eq!(reserve.actual_assets, accounts.vault.amount, TcapError::InvalidReserve);

    let backing = TinExitBackingV1 {
        native_pending: args.native_pending,
        native_settled: args.native_settled,
        epoch_payouts: 0,
        reconciliation_hash: args.reconciliation_hash,
    };
    backing.validate(reserve)?;
    let total = reserve.total_liabilities().ok_or(TcapError::ArithmeticOverflow)?
        .checked_add(args.outstanding_legacy_withdrawals).ok_or(TcapError::ArithmeticOverflow)?;
    require!(reserve.actual_assets >= total, TcapError::InvalidReserveLiability);
    let withdrawals = reserve.authorized_withdrawal_liabilities
        .checked_add(args.outstanding_legacy_withdrawals).ok_or(TcapError::ArithmeticOverflow)?;

    let minimum = Rent::get()?.minimum_balance(TRACKED_RESERVE_SPACE);
    if let Some(top_up) = minimum.checked_sub(reserve_info.lamports()).filter(|amount| *amount > 0) {
        anchor_lang::system_program::transfer(
            CpiContext::new(accounts.system_program.to_account_info(), anchor_lang::system_program::Transfer {
                from: accounts.governance.to_account_info(),
                to: reserve_info.clone(),
            }),
            top_up,
        )?;
    }
    reserve_info.realloc(TRACKED_RESERVE_SPACE, true)?;
    write_tin_exit_backing(&reserve_info, backing)?;
    reserve.authorized_withdrawal_liabilities = withdrawals;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn backing() -> TinExitBackingV1 {
        TinExitBackingV1 { native_pending: 30, native_settled: 10, epoch_payouts: 0, reconciliation_hash: [1; 32] }
    }

    #[test]
    fn spends_settled_and_carries_only_paid_pending_until_accounted() {
        let (paid, pending_spent) = backing().exit(16).unwrap();
        assert_eq!(pending_spent, 6);
        assert_eq!((paid.native_pending, paid.native_settled, paid.epoch_payouts), (24, 0, 6));
        let (accounted, net) = paid.account_epoch(20).unwrap();
        assert_eq!(net, 14);
        assert_eq!((accounted.native_pending, accounted.native_settled, accounted.epoch_payouts), (10, 14, 0));
    }

    #[test]
    fn fully_paid_epoch_accounts_zero_net() {
        let (paid, _) = backing().exit(16).unwrap();
        assert!(paid.account_epoch(5).is_err());
        let (accounted, net) = paid.account_epoch(6).unwrap();
        assert_eq!(net, 0);
        assert_eq!((accounted.native_pending, accounted.native_settled, accounted.epoch_payouts), (24, 0, 0));
    }

    #[test]
    fn reserve_partition_and_gross_epoch_limit_cannot_wrap() {
        let wide = TinExitBackingV1 { native_pending: u64::MAX - 1, native_settled: 0, epoch_payouts: 1, ..backing() };
        assert!(wide.fund(1).is_err());
        assert!(backing().exit(41).is_err());
        assert!(backing().exit(0).is_err());
    }

    #[test]
    fn anchor_serialization_keeps_extension_and_legacy_backing() {
        let state = TcapReserveStateV1 {
            version: 1,
            protocol_version: 1,
            asset_state: Pubkey::new_unique(),
            asset_entry: Pubkey::new_unique(),
            future_vault: Pubkey::new_unique(),
            reserve_authority: Pubkey::new_unique(),
            actual_assets: 100,
            pending_liabilities: 50,
            settled_confidential_liabilities: 20,
            authorized_withdrawal_liabilities: 10,
            reserved_refund_liabilities: 5,
            accounting_epoch: 1,
            funding_enabled: true,
            paused: false,
            bump: 1,
            reserve_authority_bump: 1,
            future_vault_bump: 1,
            transfer_pending: 5,
        };
        let mut bytes = [0; TRACKED_RESERVE_SPACE];
        state.try_serialize(&mut &mut bytes[..]).unwrap();
        let reserve_key = Pubkey::new_unique();
        let mut lamports = 1;
        let info = AccountInfo::new(&reserve_key, false, true, &mut lamports, &mut bytes, &crate::ID, false, 0);
        write_tin_exit_backing(&info, backing()).unwrap();
        let mut reserve = Account::<TcapReserveStateV1>::try_from(&info).unwrap();
        let (next, pending_spent) = plan_tin_exit_backing(&reserve, 16).unwrap();
        let settled_spent = 16 - pending_spent;
        reserve.actual_assets -= 16;
        reserve.pending_liabilities -= pending_spent;
        reserve.settled_confidential_liabilities -= settled_spent;
        write_tin_exit_backing(&info, next).unwrap();
        reserve.exit(&crate::ID).unwrap();

        let reread = Account::<TcapReserveStateV1>::try_from(&info).unwrap();
        let tracked = read_tin_exit_backing(&reread).unwrap().unwrap();
        assert_eq!(tracked, next);
        assert_eq!(reread.pending_liabilities - tracked.native_pending, 20);
        assert_eq!(reread.settled_confidential_liabilities - tracked.native_settled, 10);
        assert_eq!(reread.authorized_withdrawal_liabilities, 10);
        assert_eq!(reread.reserved_refund_liabilities, 5);
        assert_eq!(reread.transfer_pending, 5);
        assert_eq!(reread.actual_assets - reread.total_liabilities().unwrap(), 10);
    }
}
