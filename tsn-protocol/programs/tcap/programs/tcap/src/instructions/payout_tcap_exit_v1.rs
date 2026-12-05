use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self,TokenAccount,TokenInterface,Mint,TransferChecked};
use crate::{authority::{TCAP_GLOBAL_CONFIG_SEED,TCAP_RESERVE_AUTHORITY_SEED},error::TcapError,state::{TcapGlobalConfigV1,TcapReserveStateV1,TcapAssetEntryV1,TcapExitPermitV1}};
use anchor_lang::solana_program::hash::hashv;
use crate::{native_exit_backing::read_tin_exit_backing, private_epoch::require_mother};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct PayoutTcapExitArgsV1 { pub destination_owner: Pubkey }

#[derive(Accounts)]
pub struct PayoutTcapExitV1<'info> {
    pub authority: Signer<'info>,
    #[account(seeds=[TCAP_GLOBAL_CONFIG_SEED],bump=config.bump)] pub config: Account<'info,TcapGlobalConfigV1>,
    #[account(mut, address = asset_entry.reserve_state @ TcapError::InvalidReserve)] pub reserve_state: Account<'info,TcapReserveStateV1>,
    #[account(seeds=[crate::authority::TCAP_ASSET_ENTRY_SEED,asset_entry.registry.as_ref(),asset_entry.asset.token_program.as_ref(),asset_entry.asset.mint.as_ref()],bump=asset_entry.bump)] pub asset_entry: Account<'info,TcapAssetEntryV1>,
    #[account(mut, constraint=!permit.consumed @ TcapError::NullifierAlreadyConsumed)] pub permit: Account<'info,TcapExitPermitV1>,
    #[account(seeds=[TCAP_RESERVE_AUTHORITY_SEED,asset_entry.key().as_ref()],bump=reserve_state.reserve_authority_bump, constraint=reserve_state.asset_entry==asset_entry.key() @ TcapError::InvalidReserve)] pub reserve_authority: UncheckedAccount<'info>,
    #[account(mut,address=asset_entry.future_vault @ TcapError::ReserveVaultUnavailable)] pub vault: InterfaceAccount<'info,TokenAccount>,
    #[account(mut, constraint=destination.mint==asset_entry.asset.mint @ TcapError::WrongAsset)] pub destination: InterfaceAccount<'info,TokenAccount>,
    #[account(address=asset_entry.asset.mint @ TcapError::WrongAsset)] pub mint: InterfaceAccount<'info,Mint>,
    pub token_program: Interface<'info,TokenInterface>,
}

pub fn handler(ctx: Context<PayoutTcapExitV1>, args: PayoutTcapExitArgsV1) -> Result<()> {
    let commitment = hashv(&[b"TCAP_EXIT_COMMIT_V1", args.destination_owner.as_ref(), ctx.accounts.destination.key().as_ref(), &ctx.accounts.permit.amount.to_le_bytes(), ctx.accounts.permit.mint.as_ref(), &ctx.accounts.permit.nonce, ctx.accounts.permit.tip.as_ref(), &ctx.accounts.permit.sequence.to_le_bytes()]).to_bytes();
    require!(commitment == ctx.accounts.permit.destination_commitment, TcapError::InvalidTipAuthorization);
    require!(ctx.accounts.permit.mint == ctx.accounts.asset_entry.asset.mint, TcapError::WrongAsset);
    let amount = ctx.accounts.permit.amount;
    let vault_before = ctx.accounts.vault.amount;
    let actual_after = vault_before.checked_sub(amount).ok_or(TcapError::InvalidReserveLiability)?;
    let destination_before = ctx.accounts.destination.amount;
    let reserve = &ctx.accounts.reserve_state;
    let remaining_withdrawals = if read_tin_exit_backing(reserve)?.is_some() {
        let mother = ctx.remaining_accounts.first().ok_or(TcapError::InvalidAuthority)?;
        require_mother(mother, &ctx.accounts.authority, ctx.accounts.config.approved_tsn_program)?;
        require!(amount > 0 && reserve.actual_assets == vault_before
            && reserve.actual_assets >= reserve.total_liabilities().ok_or(TcapError::ArithmeticOverflow)?,
            TcapError::InvalidReserveLiability);
        require_keys_eq!(ctx.accounts.asset_entry.registry, ctx.accounts.config.asset_registry, TcapError::WrongAsset);
        require_keys_eq!(reserve.future_vault, ctx.accounts.vault.key(), TcapError::InvalidReserve);
        require_keys_eq!(reserve.reserve_authority, ctx.accounts.reserve_authority.key(), TcapError::InvalidReserve);
        require_keys_eq!(ctx.accounts.vault.owner, ctx.accounts.reserve_authority.key(), TcapError::InvalidReserve);
        require_keys_eq!(ctx.accounts.destination.owner, args.destination_owner, TcapError::InvalidTipAuthorization);
        require_keys_neq!(ctx.accounts.vault.key(), ctx.accounts.destination.key(), TcapError::InvalidReserve);
        let program = ctx.accounts.token_program.key();
        require_keys_eq!(program, ctx.accounts.asset_entry.asset.token_program, TcapError::InvalidTokenProgram);
        for token_account in [
            ctx.accounts.vault.to_account_info(), ctx.accounts.destination.to_account_info(), ctx.accounts.mint.to_account_info()
        ] {
            require_keys_eq!(*token_account.owner, program, TcapError::InvalidTokenProgram);
        }
        Some(reserve.authorized_withdrawal_liabilities.checked_sub(amount).ok_or(TcapError::InvalidReserveLiability)?)
    } else {
        None
    };
    let asset_entry = ctx.accounts.asset_entry.key();
    let seeds: &[&[u8]] = &[TCAP_RESERVE_AUTHORITY_SEED, asset_entry.as_ref(), &[reserve.reserve_authority_bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(ctx.accounts.token_program.to_account_info(), TransferChecked {
            from: ctx.accounts.vault.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.destination.to_account_info(),
            authority: ctx.accounts.reserve_authority.to_account_info(),
        }, &[seeds]),
        amount, ctx.accounts.mint.decimals
    )?;
    if let Some(withdrawals) = remaining_withdrawals {
        ctx.accounts.vault.reload()?;
        ctx.accounts.destination.reload()?;
        require_eq!(ctx.accounts.vault.amount, actual_after, TcapError::UnexpectedTokenBalanceDelta);
        require_eq!(ctx.accounts.destination.amount.checked_sub(destination_before)
            .ok_or(TcapError::UnexpectedTokenBalanceDelta)?, amount, TcapError::UnexpectedTokenBalanceDelta);
        ctx.accounts.reserve_state.authorized_withdrawal_liabilities = withdrawals;
    }
    ctx.accounts.reserve_state.actual_assets = actual_after;
    ctx.accounts.permit.consumed=true; Ok(())
}
