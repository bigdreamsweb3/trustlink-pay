use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::{hash, hashv};
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};
use solana_program::poseidon::{self, Endianness, Parameters};

use crate::{
    authority::{TCAP_ASSET_ENTRY_SEED, TCAP_GLOBAL_CONFIG_SEED},
    error::TcapError,
    private_funding::{
        append_funded_leaf, funded_leaf, funding_zero_hashes, FundingRootHistoryEntryV2,
        TcapFundingMerkleRootV1, FUNDING_ROOT_HISTORY_CAPACITY, FUNDING_TREE_CAPACITY,
        FUNDING_TREE_DEPTH,
    },
    state::{TcapAssetEntryV1, TcapAssetStatusV1, TcapGlobalConfigV1, TcapRiskStateV1},
};

pub const CHANNEL_SEED: &[u8] = b"tcap:channel:v1";
pub const CHANNEL_FUNDING_SEED: &[u8] = b"tcap:channel-funding:v1";
pub(crate) const PRIVATE_CHANNEL_GPRU_PROGRAM_ID: Pubkey =
    pubkey!("6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR");
const CHANNEL_VERIFIER_SEED: &[u8] = b"gpru:channel-vk:v1";
const CHANNEL_STATE_DOMAIN: &[u8] = b"TSN_PC_CUSTODY_STATE_V1";
const PRIVATE_STATE_TREE_LEVELS: usize = 16;

#[account]
pub struct TcapPrivateChannelV1 {
    pub version: u8,
    pub bump: u8,
    pub channel_id: [u8; 32],
    pub asset_entry: Pubkey,
    pub scope: [u8; 32],
    pub root: [u8; 32],
    pub next_sequence: u64,
    pub backing: u64,
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
}

impl TcapPrivateChannelV1 {
    pub const VERSION: u8 = 1;
    pub const SPACE: usize = 8 + 1 + 1 + 6 * 32 + 2 * 8;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializePrivateChannelArgsV1 {
    pub channel_id: [u8; 32],
    pub circuit_commitment: [u8; 32],
    pub verifying_key_commitment: [u8; 32],
}

#[derive(Accounts)]
#[instruction(args: InitializePrivateChannelArgsV1)]
pub struct InitializePrivateChannelV1<'info> {
    #[account(mut, address = config.governance_authority @ TcapError::InvalidAuthority)]
    pub governance: Signer<'info>,
    #[account(seeds = [TCAP_GLOBAL_CONFIG_SEED], bump = config.bump,
        constraint = !config.paused @ TcapError::ProtocolPaused)]
    pub config: Box<Account<'info, TcapGlobalConfigV1>>,
    #[account(
        seeds = [TCAP_ASSET_ENTRY_SEED, config.asset_registry.as_ref(), token_program.key().as_ref(), mint.key().as_ref()],
        bump = asset_entry.bump,
        constraint = asset_entry.registry == config.asset_registry @ TcapError::InvalidPda,
        constraint = asset_entry.asset.token_program == token_program.key() @ TcapError::InvalidTokenProgram,
        constraint = asset_entry.asset.mint == mint.key() @ TcapError::WrongAsset,
        constraint = asset_entry.decimals == mint.decimals @ TcapError::InvalidMintDecimals,
        constraint = !asset_entry.paused && !asset_entry.deprecated @ TcapError::AssetUnavailable,
        constraint = asset_entry.status == TcapAssetStatusV1::Active @ TcapError::AssetUnavailable,
        constraint = asset_entry.risk_state == TcapRiskStateV1::Approved @ TcapError::AssetUnavailable,
    )]
    pub asset_entry: Box<Account<'info, TcapAssetEntryV1>>,
    #[account(init, payer = governance, space = TcapPrivateChannelV1::SPACE,
        seeds = [CHANNEL_SEED, asset_entry.key().as_ref(), args.channel_id.as_ref()], bump)]
    pub channel: Box<Account<'info, TcapPrivateChannelV1>>,
    #[account(init, payer = governance, space = TcapFundingMerkleRootV1::SPACE,
        seeds = [CHANNEL_FUNDING_SEED, channel.key().as_ref()], bump)]
    pub funding_root: Box<Account<'info, TcapFundingMerkleRootV1>>,
    #[account(init_if_needed, payer = governance, associated_token::mint = mint,
        associated_token::authority = channel, associated_token::token_program = token_program)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    /// CHECK: GPRU owner, PDA and immutable verifier commitments checked in the handler.
    pub verifier: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct FundPrivateChannelV1<'info> {
    pub depositor: Signer<'info>,
    #[account(seeds = [TCAP_GLOBAL_CONFIG_SEED], bump = config.bump,
        constraint = !config.paused @ TcapError::ProtocolPaused)]
    pub config: Box<Account<'info, TcapGlobalConfigV1>>,
    #[account(
        seeds = [TCAP_ASSET_ENTRY_SEED, config.asset_registry.as_ref(), token_program.key().as_ref(), mint.key().as_ref()],
        bump = asset_entry.bump,
        constraint = asset_entry.registry == config.asset_registry @ TcapError::InvalidPda,
        constraint = asset_entry.asset.token_program == token_program.key() @ TcapError::InvalidTokenProgram,
        constraint = asset_entry.asset.mint == mint.key() @ TcapError::WrongAsset,
        constraint = asset_entry.decimals == mint.decimals @ TcapError::InvalidMintDecimals,
        constraint = asset_entry.deposits_enabled @ TcapError::AssetUnavailable,
        constraint = !asset_entry.paused && !asset_entry.deprecated @ TcapError::AssetUnavailable,
        constraint = asset_entry.status == TcapAssetStatusV1::Active @ TcapError::AssetUnavailable,
        constraint = asset_entry.risk_state == TcapRiskStateV1::Approved @ TcapError::AssetUnavailable,
    )]
    pub asset_entry: Box<Account<'info, TcapAssetEntryV1>>,
    #[account(mut, seeds = [CHANNEL_SEED, asset_entry.key().as_ref(), channel.channel_id.as_ref()],
        bump = channel.bump, has_one = asset_entry @ TcapError::WrongAsset,
        constraint = channel.version == TcapPrivateChannelV1::VERSION @ TcapError::InvalidPda)]
    pub channel: Box<Account<'info, TcapPrivateChannelV1>>,
    #[account(mut, seeds = [CHANNEL_FUNDING_SEED, channel.key().as_ref()], bump = funding_root.bump)]
    pub funding_root: Box<Account<'info, TcapFundingMerkleRootV1>>,
    #[account(mut, token::mint = mint, token::authority = depositor)]
    pub source: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = channel,
        associated_token::token_program = token_program)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct PrivateChannelFundedV1 {
    pub channel: Pubkey,
    pub funding_root: Pubkey,
    pub leaf_index: u64,
    pub note_commitment: [u8; 32],
    pub token_id: u32,
    pub amount: u64,
    pub funded_leaf: [u8; 32],
    pub root: [u8; 32],
    pub leaf_count: u64,
}

pub(crate) fn validate_channel_verifier(
    verifier: &AccountInfo,
    circuit_commitment: &[u8; 32],
    verifying_key_commitment: &[u8; 32],
) -> Result<()> {
    require!(
        circuit_commitment != &[0; 32] && verifying_key_commitment != &[0; 32],
        TcapError::EmptyCommitment
    );
    require_keys_eq!(
        *verifier.owner,
        PRIVATE_CHANNEL_GPRU_PROGRAM_ID,
        TcapError::InvalidPda
    );
    let (address, bump) = Pubkey::find_program_address(
        &[CHANNEL_VERIFIER_SEED, verifying_key_commitment],
        &PRIVATE_CHANNEL_GPRU_PROGRAM_ID,
    );
    require_keys_eq!(verifier.key(), address, TcapError::InvalidPda);
    let data = verifier.try_borrow_data()?;
    let discriminator = hash(b"account:GpruChannelVerifierV1").to_bytes();
    require!(
        data.len() >= 75
            && data[..8] == discriminator[..8]
            && data[8..11] == [1, bump, 1]
            && &data[11..43] == circuit_commitment
            && &data[43..75] == verifying_key_commitment,
        TcapError::ProofVerifierDisabled
    );
    Ok(())
}

fn channel_scope(channel: &Pubkey) -> [u8; 32] {
    let mut scope = hashv(&[b"TSN_PC_SCOPE_V1\0", crate::ID.as_ref(), channel.as_ref()]).to_bytes();
    scope[0] &= 0x1f;
    scope
}

fn empty_private_tree_root() -> Result<[u8; 32]> {
    let mut node = [0; 32];
    for _ in 0..PRIVATE_STATE_TREE_LEVELS {
        node = poseidon::hashv(
            Parameters::Bn254X5,
            Endianness::BigEndian,
            &[node.as_slice(); 4],
        )
        .map_err(|_| error!(TcapError::InvalidFundingRoot))?
        .to_bytes();
    }
    Ok(node)
}

fn genesis_root(scope: &[u8; 32], token_id: u32) -> Result<[u8; 32]> {
    let mut domain = [0; 32];
    domain[32 - CHANNEL_STATE_DOMAIN.len()..].copy_from_slice(CHANNEL_STATE_DOMAIN);
    let mut asset = [0; 32];
    asset[28..].copy_from_slice(&token_id.to_be_bytes());
    let empty_private_tree = empty_private_tree_root()?;
    poseidon::hashv(
        Parameters::Bn254X5,
        Endianness::BigEndian,
        &[
            &domain,
            scope,
            &asset,
            &empty_private_tree,
            &empty_private_tree,
        ],
    )
    .map(|digest| digest.to_bytes())
    .map_err(|_| error!(TcapError::InvalidFundingRoot))
}

pub fn initialize(
    ctx: Context<InitializePrivateChannelV1>,
    args: InitializePrivateChannelArgsV1,
) -> Result<()> {
    require!(args.channel_id != [0; 32], TcapError::EmptyCommitment);
    require!(
        ctx.accounts.config.protocol_version == 1,
        TcapError::InvalidFundingRoot
    );
    require!(
        ctx.accounts.asset_entry.token_id != 0,
        TcapError::WrongAsset
    );
    validate_channel_verifier(
        &ctx.accounts.verifier.to_account_info(),
        &args.circuit_commitment,
        &args.verifying_key_commitment,
    )?;

    let scope = channel_scope(&ctx.accounts.channel.key());
    let root = genesis_root(&scope, ctx.accounts.asset_entry.token_id)?;
    let empty_funding_tree = funding_zero_hashes()?[FUNDING_TREE_DEPTH];
    ctx.accounts.channel.set_inner(TcapPrivateChannelV1 {
        version: TcapPrivateChannelV1::VERSION,
        bump: ctx.bumps.channel,
        channel_id: args.channel_id,
        asset_entry: ctx.accounts.asset_entry.key(),
        scope,
        root,
        next_sequence: 0,
        backing: 0,
        circuit_commitment: args.circuit_commitment,
        verifying_key_commitment: args.verifying_key_commitment,
    });
    ctx.accounts
        .funding_root
        .set_inner(TcapFundingMerkleRootV1 {
            version: TcapFundingMerkleRootV1::VERSION,
            protocol_version: ctx.accounts.config.protocol_version,
            bump: ctx.bumps.funding_root,
            current_root: empty_funding_tree,
            leaf_count: 0,
            frontier: vec![[0; 32]; FUNDING_TREE_DEPTH],
            history: vec![FundingRootHistoryEntryV2::default(); FUNDING_ROOT_HISTORY_CAPACITY],
            next_history_index: 0,
            history_count: 0,
            legacy_tail: false,
        });
    Ok(())
}

pub fn fund(
    ctx: Context<FundPrivateChannelV1>,
    amount: u64,
    note_commitment: [u8; 32],
) -> Result<()> {
    let accounts = ctx.accounts;
    fund_channel(
        ChannelFundingAccounts {
            token_id: accounts.asset_entry.token_id,
            channel: &mut accounts.channel,
            source: &mut accounts.source,
            vault: &mut accounts.vault,
            mint: &accounts.mint,
            token_program: &accounts.token_program,
            funding_root: &mut accounts.funding_root,
        },
        accounts.depositor.to_account_info(),
        &[],
        amount,
        note_commitment,
    )
}

pub(crate) struct ChannelFundingAccounts<'a, 'info> {
    pub token_id: u32,
    pub channel: &'a mut Account<'info, TcapPrivateChannelV1>,
    pub source: &'a mut Account<'info, TokenAccount>,
    pub vault: &'a mut Account<'info, TokenAccount>,
    pub mint: &'a Account<'info, Mint>,
    pub token_program: &'a Program<'info, Token>,
    pub funding_root: &'a mut Account<'info, TcapFundingMerkleRootV1>,
}

pub(crate) fn fund_channel<'info>(
    accounts: ChannelFundingAccounts<'_, 'info>,
    authority: AccountInfo<'info>,
    signer_seeds: &[&[&[u8]]],
    amount: u64,
    note_commitment: [u8; 32],
) -> Result<()> {
    require!(amount > 0, TcapError::InvalidDepositAmount);
    accounts.funding_root.validate()?;
    require!(
        accounts.funding_root.leaf_count < FUNDING_TREE_CAPACITY,
        TcapError::InvalidFundingRoot
    );
    let leaf = funded_leaf(&note_commitment, accounts.token_id, amount)?;
    let vault_before = accounts.vault.amount;
    require!(
        accounts.channel.backing <= vault_before,
        TcapError::InvalidReserveLiability
    );
    let expected_vault = vault_before
        .checked_add(amount)
        .ok_or(TcapError::ArithmeticOverflow)?;
    let expected_source = accounts
        .source
        .amount
        .checked_sub(amount)
        .ok_or(TcapError::InvalidDepositAmount)?;
    let next_backing = accounts
        .channel
        .backing
        .checked_add(amount)
        .ok_or(TcapError::ArithmeticOverflow)?;

    token::transfer_checked(
        CpiContext::new_with_signer(
            accounts.token_program.to_account_info(),
            TransferChecked {
                from: accounts.source.to_account_info(),
                mint: accounts.mint.to_account_info(),
                to: accounts.vault.to_account_info(),
                authority,
            },
            signer_seeds,
        ),
        amount,
        accounts.mint.decimals,
    )?;
    accounts.source.reload()?;
    accounts.vault.reload()?;
    require!(
        accounts.source.amount == expected_source && accounts.vault.amount == expected_vault,
        TcapError::UnexpectedTokenBalanceDelta
    );

    let index = append_funded_leaf(accounts.funding_root, leaf)?;
    accounts.channel.backing = next_backing;
    emit!(PrivateChannelFundedV1 {
        channel: accounts.channel.key(),
        funding_root: accounts.funding_root.key(),
        leaf_index: u64::from(index),
        note_commitment,
        token_id: accounts.token_id,
        amount,
        funded_leaf: leaf,
        root: accounts.funding_root.current_root,
        leaf_count: accounts.funding_root.leaf_count,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_genesis_matches_independent_poseidon_vector() {
        let scope = channel_scope(&Pubkey::new_from_array([0x44; 32]));
        assert_eq!(
            scope,
            [
                0x04, 0xf7, 0xc1, 0x07, 0x67, 0x24, 0xbb, 0xb4, 0x82, 0xb2, 0x4e, 0xe6, 0x46, 0x54,
                0x11, 0x48, 0xd0, 0xbf, 0xdb, 0x28, 0x89, 0x27, 0xbd, 0xec, 0x56, 0xd0, 0x76, 0x72,
                0xb2, 0xfd, 0x68, 0xa6,
            ]
        );
        assert_eq!(
            funding_zero_hashes().unwrap()[FUNDING_TREE_DEPTH],
            [
                0x2f, 0x68, 0xa1, 0xc5, 0x8e, 0x25, 0x7e, 0x42, 0xa1, 0x7a, 0x6c, 0x61, 0xdf, 0xf5,
                0x55, 0x1e, 0xd5, 0x60, 0xb9, 0x92, 0x2a, 0xb1, 0x19, 0xd5, 0xac, 0x8e, 0x18, 0x4c,
                0x97, 0x34, 0xea, 0xd9,
            ]
        );
        assert_eq!(
            empty_private_tree_root().unwrap(),
            [
                0x15, 0x13, 0x99, 0xc7, 0x24, 0xe1, 0x74, 0x08, 0xa7, 0xa4, 0x3c, 0xda, 0xdb, 0xa2,
                0xfc, 0x00, 0x0d, 0xa9, 0x33, 0x9c, 0x56, 0xe4, 0xd4, 0x9c, 0x6c, 0xde, 0xe6, 0xc4,
                0x35, 0x6f, 0xbc, 0x68,
            ]
        );
        assert_eq!(
            genesis_root(&scope, 7).unwrap(),
            [
                0x29, 0xf5, 0x36, 0xf5, 0xf2, 0x32, 0xa2, 0xd3, 0x5c, 0x65, 0x92, 0xff, 0x2a, 0xda,
                0x0a, 0xd5, 0xca, 0xfb, 0xa9, 0x1e, 0x98, 0x7c, 0xce, 0xf3, 0x68, 0xa3, 0x75, 0x93,
                0x5e, 0xe8, 0x46, 0x13,
            ]
        );
    }
}
