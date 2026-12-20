use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    hash::{hash, hashv},
    instruction::{AccountMeta, Instruction},
    poseidon::{self, Endianness, Parameters},
    program::invoke,
};
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use super::private_channel_funding::{
    validate_channel_verifier, TcapPrivateChannelV1, CHANNEL_FUNDING_SEED, CHANNEL_SEED,
    PRIVATE_CHANNEL_GPRU_PROGRAM_ID,
};
use crate::{
    authority::{TCAP_ASSET_ENTRY_SEED, TCAP_GLOBAL_CONFIG_SEED},
    error::TcapError,
    private_funding::{TcapFundingMerkleRootV1, BN254_MODULUS},
    state::{TcapAssetEntryV1, TcapAssetStatusV1, TcapGlobalConfigV1, TcapRiskStateV1},
};

pub const CHANNEL_MEMOS_SEED: &[u8] = b"tcap:channel-memos:v1";
const SLOT_COUNT: usize = 2;
const MEMO_BYTES: usize = 128;

#[account]
pub struct TcapPrivateChannelMemosV1 {
    pub bump: u8,
    pub channel: Pubkey,
    pub first_sequence: u64,
    pub receipt_digest: [u8; 32],
    pub publisher: Pubkey,
}

impl TcapPrivateChannelMemosV1 {
    pub const SPACE: usize = 8 + 1 + 32 + 8 + 32 + 32;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct PublishPrivateChannelMemosArgsV1 {
    pub first_sequence: u64,
    pub receipt_digest: [u8; 32],
    pub intent_commitments: [[u8; 32]; SLOT_COUNT],
    pub memos: [[[u8; MEMO_BYTES]; 2]; SLOT_COUNT],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ApplyPrivateChannelCheckpointArgsV1 {
    pub previous_root: [u8; 32],
    pub next_root: [u8; 32],
    pub first_sequence: u64,
    pub funding_root: [u8; 32],
    pub funding_count: u64,
    pub withdrawal_amount: u64,
    pub proof_a: [u8; 64],
    pub proof_b: [u8; 128],
    pub proof_c: [u8; 64],
}

#[derive(Accounts)]
#[instruction(args: PublishPrivateChannelMemosArgsV1)]
pub struct PublishPrivateChannelMemosV1<'info> {
    #[account(mut)]
    pub publisher: Signer<'info>,
    #[account(seeds = [CHANNEL_SEED, channel.asset_entry.as_ref(), channel.channel_id.as_ref()],
        bump = channel.bump,
        constraint = channel.version == TcapPrivateChannelV1::VERSION @ TcapError::InvalidPda)]
    pub channel: Box<Account<'info, TcapPrivateChannelV1>>,
    #[account(address = channel.asset_entry @ TcapError::WrongAsset)]
    pub asset_entry: Box<Account<'info, TcapAssetEntryV1>>,
    #[account(init, payer = publisher, space = TcapPrivateChannelMemosV1::SPACE,
        seeds = [CHANNEL_MEMOS_SEED, channel.key().as_ref(), args.receipt_digest.as_ref(), publisher.key().as_ref()], bump)]
    pub publication: Box<Account<'info, TcapPrivateChannelMemosV1>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClosePrivateChannelMemosV1<'info> {
    #[account(mut)]
    pub publisher: Signer<'info>,
    #[account(mut, close = publisher, has_one = publisher,
        seeds = [CHANNEL_MEMOS_SEED, publication.channel.as_ref(), publication.receipt_digest.as_ref(), publisher.key().as_ref()],
        bump = publication.bump)]
    pub publication: Box<Account<'info, TcapPrivateChannelMemosV1>>,
}

#[derive(Accounts)]
pub struct ApplyPrivateChannelCheckpointV1<'info> {
    #[account(seeds = [TCAP_GLOBAL_CONFIG_SEED], bump = config.bump,
        constraint = !config.paused @ TcapError::ProtocolPaused)]
    pub config: Box<Account<'info, TcapGlobalConfigV1>>,
    #[account(seeds = [TCAP_ASSET_ENTRY_SEED, config.asset_registry.as_ref(), token_program.key().as_ref(), mint.key().as_ref()],
        bump = asset_entry.bump,
        constraint = asset_entry.registry == config.asset_registry @ TcapError::InvalidPda,
        constraint = asset_entry.asset.mint == mint.key() @ TcapError::WrongAsset,
        constraint = asset_entry.asset.token_program == token_program.key() @ TcapError::InvalidTokenProgram,
        constraint = asset_entry.decimals == mint.decimals @ TcapError::InvalidMintDecimals,
        constraint = !asset_entry.paused && !asset_entry.deprecated @ TcapError::AssetUnavailable,
        constraint = asset_entry.status == TcapAssetStatusV1::Active @ TcapError::AssetUnavailable,
        constraint = asset_entry.risk_state == TcapRiskStateV1::Approved @ TcapError::AssetUnavailable)]
    pub asset_entry: Box<Account<'info, TcapAssetEntryV1>>,
    #[account(mut, seeds = [CHANNEL_SEED, asset_entry.key().as_ref(), channel.channel_id.as_ref()],
        bump = channel.bump, has_one = asset_entry @ TcapError::WrongAsset,
        constraint = channel.version == TcapPrivateChannelV1::VERSION @ TcapError::InvalidPda)]
    pub channel: Box<Account<'info, TcapPrivateChannelV1>>,
    #[account(seeds = [CHANNEL_FUNDING_SEED, channel.key().as_ref()], bump = funding_root.bump)]
    pub funding_root: Box<Account<'info, TcapFundingMerkleRootV1>>,
    #[account(mut, close = publisher, has_one = channel, has_one = publisher,
        seeds = [CHANNEL_MEMOS_SEED, channel.key().as_ref(), publication.receipt_digest.as_ref(), publisher.key().as_ref()],
        bump = publication.bump)]
    pub publication: Box<Account<'info, TcapPrivateChannelMemosV1>>,
    /// CHECK: constrained to the signer that originally funded the publication account.
    #[account(mut)]
    pub publisher: UncheckedAccount<'info>,
    /// CHECK: canonical executable GPRU program address.
    #[account(address = PRIVATE_CHANNEL_GPRU_PROGRAM_ID, executable)]
    pub gpru_program: UncheckedAccount<'info>,
    /// CHECK: canonical GPRU PDA and enabled verifier commitments checked in the handler.
    pub verifier: UncheckedAccount<'info>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = channel,
        associated_token::token_program = token_program)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    #[account(mut)]
    pub destination: Option<Box<Account<'info, TokenAccount>>>,
}

#[event]
pub struct PrivateChannelCheckpointAcceptedV1 {
    pub channel: Pubkey,
    pub root: [u8; 32],
    pub first_sequence: u64,
    pub receipt_digest: [u8; 32],
    pub withdrawal_amount: u64,
    pub destination: Pubkey,
}

fn scalar_bytes(bytes: &[u8]) -> [u8; 32] {
    let mut scalar = [0; 32];
    scalar[32 - bytes.len()..].copy_from_slice(bytes);
    scalar
}

fn poseidon_hash(inputs: &[[u8; 32]]) -> Result<[u8; 32]> {
    let inputs: Vec<_> = inputs.iter().map(|value| value.as_slice()).collect();
    poseidon::hashv(Parameters::Bn254X5, Endianness::BigEndian, &inputs)
        .map(|digest| digest.to_bytes())
        .map_err(|_| error!(TcapError::InvalidChannelPublication))
}

fn published_digest(
    scope: [u8; 32],
    token_id: u32,
    args: &PublishPrivateChannelMemosArgsV1,
) -> Result<[u8; 32]> {
    args.first_sequence
        .checked_add(SLOT_COUNT as u64)
        .ok_or(TcapError::ArithmeticOverflow)?;
    let asset = scalar_bytes(&token_id.to_be_bytes());
    let domain = scalar_bytes(b"TSN_PC_CHECKPOINT_SLOT_V1");
    let mut receipts = [[0; 32]; SLOT_COUNT];
    for (index, receipt) in receipts.iter_mut().enumerate() {
        let intent = args.intent_commitments[index];
        require!(intent < BN254_MODULUS, TcapError::InvalidChannelPublication);
        let [first, second] = &args.memos[index];
        let memo = hashv(&[b"TSN_PC_SLOT_MEMOS_V1\0", first, second]).to_bytes();
        *receipt = poseidon_hash(&[
            domain,
            scope,
            asset,
            scalar_bytes(&(args.first_sequence + index as u64).to_be_bytes()),
            intent,
            scalar_bytes(&memo[..16]),
            scalar_bytes(&memo[16..]),
        ])?;
    }
    poseidon_hash(&[
        scalar_bytes(b"TSN_PC_CHECKPOINT_BATCH_V1"),
        scope,
        asset,
        scalar_bytes(&args.first_sequence.to_be_bytes()),
        receipts[0],
        receipts[1],
    ])
}

pub fn publish_memos(
    ctx: Context<PublishPrivateChannelMemosV1>,
    args: PublishPrivateChannelMemosArgsV1,
) -> Result<()> {
    let channel = &ctx.accounts.channel;
    require_eq!(
        args.first_sequence,
        channel.next_sequence,
        TcapError::InvalidChannelCheckpoint
    );
    let digest = published_digest(channel.scope, ctx.accounts.asset_entry.token_id, &args)?;
    require!(
        digest == args.receipt_digest,
        TcapError::InvalidChannelPublication
    );
    ctx.accounts
        .publication
        .set_inner(TcapPrivateChannelMemosV1 {
            bump: ctx.bumps.publication,
            channel: channel.key(),
            first_sequence: args.first_sequence,
            receipt_digest: digest,
            publisher: ctx.accounts.publisher.key(),
        });
    Ok(())
}

fn verify_checkpoint(
    accounts: &ApplyPrivateChannelCheckpointV1,
    destination: Pubkey,
    args: &ApplyPrivateChannelCheckpointArgsV1,
) -> Result<()> {
    let channel = &accounts.channel;
    validate_channel_verifier(
        &accounts.verifier.to_account_info(),
        &channel.circuit_commitment,
        &channel.verifying_key_commitment,
    )?;
    let destination = destination.to_bytes();
    let inputs = [
        channel.scope,
        scalar_bytes(&accounts.asset_entry.token_id.to_be_bytes()),
        channel.root,
        args.next_root,
        scalar_bytes(&channel.next_sequence.to_be_bytes()),
        accounts.publication.receipt_digest,
        args.funding_root,
        scalar_bytes(&args.funding_count.to_be_bytes()),
        scalar_bytes(&args.withdrawal_amount.to_be_bytes()),
        scalar_bytes(&destination[..16]),
        scalar_bytes(&destination[16..]),
    ];
    let mut data = Vec::with_capacity(8 + 64 + 128 + 64 + inputs.len() * 32);
    data.extend_from_slice(&hash(b"global:verify_channel_checkpoint_v1").to_bytes()[..8]);
    data.extend_from_slice(&args.proof_a);
    data.extend_from_slice(&args.proof_b);
    data.extend_from_slice(&args.proof_c);
    for input in inputs {
        data.extend_from_slice(&input);
    }
    invoke(
        &Instruction {
            program_id: PRIVATE_CHANNEL_GPRU_PROGRAM_ID,
            accounts: vec![AccountMeta::new_readonly(accounts.verifier.key(), false)],
            data,
        },
        &[
            accounts.verifier.to_account_info(),
            accounts.gpru_program.to_account_info(),
        ],
    )?;
    Ok(())
}

fn plan_checkpoint(
    channel: &TcapPrivateChannelV1,
    publication_sequence: u64,
    vault_amount: u64,
    args: &ApplyPrivateChannelCheckpointArgsV1,
) -> Result<(u64, u64)> {
    require!(
        args.first_sequence == channel.next_sequence
            && publication_sequence == channel.next_sequence
            && args.previous_root == channel.root
            && args.next_root != channel.root
            && args.next_root != [0; 32]
            && args.next_root < BN254_MODULUS,
        TcapError::InvalidChannelCheckpoint
    );
    let next_sequence = channel
        .next_sequence
        .checked_add(SLOT_COUNT as u64)
        .ok_or(TcapError::ArithmeticOverflow)?;
    require_gte!(
        vault_amount,
        channel.backing,
        TcapError::InvalidReserveLiability
    );
    let next_backing = channel
        .backing
        .checked_sub(args.withdrawal_amount)
        .ok_or(TcapError::InvalidReserveLiability)?;
    Ok((next_sequence, next_backing))
}

pub fn apply_checkpoint(
    ctx: Context<ApplyPrivateChannelCheckpointV1>,
    args: ApplyPrivateChannelCheckpointArgsV1,
) -> Result<()> {
    let channel = &ctx.accounts.channel;
    let vault_before = ctx.accounts.vault.amount;
    let (next_sequence, next_backing) = plan_checkpoint(
        channel,
        ctx.accounts.publication.first_sequence,
        vault_before,
        &args,
    )?;
    ctx.accounts
        .funding_root
        .accepts_root_and_count(&args.funding_root, args.funding_count)?;
    let destination = match (&ctx.accounts.destination, args.withdrawal_amount) {
        (None, 0) => Pubkey::default(),
        (Some(account), amount) if amount > 0 => {
            require!(
                ctx.accounts.asset_entry.withdrawals_enabled,
                TcapError::AssetUnavailable
            );
            require_keys_eq!(account.mint, ctx.accounts.mint.key(), TcapError::WrongAsset);
            require_keys_neq!(
                account.key(),
                ctx.accounts.vault.key(),
                TcapError::InvalidChannelDestination
            );
            require_keys_neq!(
                account.key(),
                Pubkey::default(),
                TcapError::InvalidChannelDestination
            );
            account.key()
        }
        _ => return err!(TcapError::InvalidChannelDestination),
    };
    verify_checkpoint(ctx.accounts, destination, &args)?;

    if let Some(destination_account) = ctx.accounts.destination.as_mut() {
        let before = destination_account.amount;
        let bump = [channel.bump];
        let signer = &[
            CHANNEL_SEED,
            channel.asset_entry.as_ref(),
            channel.channel_id.as_ref(),
            &bump,
        ];
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: destination_account.to_account_info(),
                    authority: channel.to_account_info(),
                },
                &[signer],
            ),
            args.withdrawal_amount,
            ctx.accounts.mint.decimals,
        )?;
        ctx.accounts.vault.reload()?;
        destination_account.reload()?;
        require!(
            vault_before.checked_sub(ctx.accounts.vault.amount) == Some(args.withdrawal_amount)
                && destination_account.amount.checked_sub(before) == Some(args.withdrawal_amount),
            TcapError::UnexpectedTokenBalanceDelta
        );
    }

    let channel = &mut ctx.accounts.channel;
    channel.root = args.next_root;
    channel.next_sequence = next_sequence;
    channel.backing = next_backing;
    emit!(PrivateChannelCheckpointAcceptedV1 {
        channel: channel.key(),
        root: channel.root,
        first_sequence: args.first_sequence,
        receipt_digest: ctx.accounts.publication.receipt_digest,
        withdrawal_amount: args.withdrawal_amount,
        destination,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_memo_bytes_match_off_chain_encoding() {
        let scope = scalar_bytes(&[1]);
        let mut args = PublishPrivateChannelMemosArgsV1 {
            first_sequence: 12,
            receipt_digest: [
                0x1a, 0x7b, 0x34, 0x4b, 0x52, 0x46, 0xed, 0x92, 0x09, 0x32, 0x28, 0x98, 0x0b, 0x19,
                0xa8, 0xaa, 0xb8, 0xb8, 0x53, 0x4e, 0xfc, 0x7a, 0x3e, 0x74, 0xe3, 0x0d, 0x3f, 0x45,
                0x75, 0x6b, 0xa8, 0x1f,
            ],
            intent_commitments: [scalar_bytes(&[4]), scalar_bytes(&[9])],
            memos: [
                [[0x11; MEMO_BYTES], [0x22; MEMO_BYTES]],
                [[0x33; MEMO_BYTES], [0x44; MEMO_BYTES]],
            ],
        };
        assert_eq!(
            published_digest(scope, 7, &args).unwrap(),
            args.receipt_digest
        );
        args.memos[0].swap(0, 1);
        assert_ne!(
            published_digest(scope, 7, &args).unwrap(),
            args.receipt_digest
        );
        args.first_sequence = u64::MAX - 1;
        assert!(published_digest(scope, 7, &args).is_err());
    }

    #[test]
    fn checkpoint_advances_from_current_head_and_pays_only_from_backing() {
        let mut channel = TcapPrivateChannelV1 {
            version: 1,
            bump: 1,
            channel_id: [2; 32],
            asset_entry: Pubkey::new_unique(),
            scope: [3; 32],
            root: [1; 32],
            next_sequence: 2,
            backing: 10,
            circuit_commitment: [0; 32],
            verifying_key_commitment: [0; 32],
        };
        let mut args = ApplyPrivateChannelCheckpointArgsV1 {
            previous_root: [1; 32],
            next_root: [2; 32],
            first_sequence: 2,
            funding_root: [4; 32],
            funding_count: 1,
            withdrawal_amount: 0,
            proof_a: [0; 64],
            proof_b: [0; 128],
            proof_c: [0; 64],
        };
        assert_eq!(plan_checkpoint(&channel, 2, 10, &args).unwrap(), (4, 10));
        assert!(plan_checkpoint(&channel, 0, 10, &args).is_err());
        assert!(plan_checkpoint(&channel, 2, 9, &args).is_err());
        args.withdrawal_amount = 4;
        assert_eq!(plan_checkpoint(&channel, 2, 11, &args).unwrap(), (4, 6));
        args.withdrawal_amount = 11;
        assert!(plan_checkpoint(&channel, 2, 11, &args).is_err());
        channel.root = args.next_root;
        channel.next_sequence = 4;
        assert!(plan_checkpoint(&channel, 2, 11, &args).is_err());
    }
}
