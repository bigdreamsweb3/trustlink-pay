use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    ed25519_program,
    hash::{hashv, Hash},
    instruction::{get_stack_height, Instruction, TRANSACTION_LEVEL_STACK_HEIGHT},
    program_option::COption,
    sysvar::instructions::{
        load_current_index_checked, load_instruction_at_checked, ID as INSTRUCTIONS_ID,
    },
};
use anchor_spl::token::{Mint, Token, TokenAccount};
use anchor_spl::token_interface::{
    Mint as InterfaceMint, TokenAccount as InterfaceTokenAccount, TokenInterface,
};

use super::{
    deposit_private_funding_v1::{fund_native, NativeFundingAccounts},
    private_channel_funding::{
        fund_channel, ChannelFundingAccounts, TcapPrivateChannelV1, CHANNEL_FUNDING_SEED,
        CHANNEL_SEED,
    },
};
use crate::{
    private_funding::funded_leaf,
    authority::{TCAP_ASSET_ENTRY_SEED, TCAP_FUNDING_ROOT_SEED, TCAP_GLOBAL_CONFIG_SEED},
    error::TcapError,
    private_funding::TcapFundingMerkleRootV1,
    state::{
        TcapAssetEntryV1, TcapAssetStatusV1, TcapGlobalConfigV1, TcapReserveStateV1,
        TcapRiskStateV1,
    },
};

pub const DEPOSIT_DELEGATE_SEED: &[u8] = b"tcap:deposit-delegate:v1";

const PERMIT_DOMAIN: &[u8] = b"trustlink:devnet:tcap-deposit-permit:v1\0";
const PERMIT_MESSAGE_PREFIX: &str = "TrustLink Devnet TCAP deposit permit v1\n";
const NATIVE_KIND: u8 = 0;
const CHANNEL_KIND: u8 = 1;


#[derive(Accounts)]
#[instruction(amount: u64, note_commitment: [u8; 32])]
pub struct TcapFundWithPermitV1<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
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
    #[account(
        mut,
        address = asset_entry.reserve_state @ TcapError::InvalidReserve,
        constraint = reserve_state.asset_entry == asset_entry.key() @ TcapError::InvalidReserve,
        constraint = reserve_state.future_vault == vault.key() @ TcapError::InvalidReserve,
        constraint = reserve_state.reserve_authority == asset_entry.reserve_authority @ TcapError::InvalidReserve,
        constraint = reserve_state.funding_enabled && !reserve_state.paused @ TcapError::AssetUnavailable,
    )]
    pub reserve_state: Box<Account<'info, TcapReserveStateV1>>,
    #[account(mut, constraint = source.mint == mint.key() @ TcapError::WrongAsset)]
    pub source: Box<InterfaceAccount<'info, InterfaceTokenAccount>>,
    #[account(
        mut,
        address = asset_entry.future_vault @ TcapError::ReserveVaultUnavailable,
        constraint = vault.mint == mint.key() @ TcapError::WrongAsset,
        constraint = vault.owner == asset_entry.reserve_authority @ TcapError::InvalidReserve,
    )]
    pub vault: Box<InterfaceAccount<'info, InterfaceTokenAccount>>,
    #[account(constraint = *mint.to_account_info().owner == token_program.key() @ TcapError::InvalidTokenProgram)]
    pub mint: Box<InterfaceAccount<'info, InterfaceMint>>,
    pub token_program: Interface<'info, TokenInterface>,
    #[account(mut, seeds = [TCAP_FUNDING_ROOT_SEED], bump = funding_root.bump)]
    pub funding_root: Box<Account<'info, TcapFundingMerkleRootV1>>,
    /// CHECK: the note-specific PDA and live token allowance authorize this deposit.
    #[account(seeds = [DEPOSIT_DELEGATE_SEED, source.owner.as_ref(), source.key().as_ref(), note_commitment.as_ref()], bump)]
    pub delegate: UncheckedAccount<'info>,

    /// CHECK: canonical instructions sysvar supplies the preceding Ed25519 verification.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(amount: u64, note_commitment: [u8; 32])]
pub struct FundPrivateChannelWithPermitV1<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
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
    #[account(
        mut,
        seeds = [CHANNEL_SEED, asset_entry.key().as_ref(), channel.channel_id.as_ref()],
        bump = channel.bump,
        has_one = asset_entry @ TcapError::WrongAsset,
        constraint = channel.version == TcapPrivateChannelV1::VERSION @ TcapError::InvalidPda,
    )]
    pub channel: Box<Account<'info, TcapPrivateChannelV1>>,
    #[account(mut, constraint = source.mint == mint.key() @ TcapError::WrongAsset)]
    pub source: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = channel,
        associated_token::token_program = token_program)]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    #[account(mut, seeds = [CHANNEL_FUNDING_SEED, channel.key().as_ref()], bump = funding_root.bump)]
    pub funding_root: Box<Account<'info, TcapFundingMerkleRootV1>>,
    /// CHECK: the note-specific PDA and live token allowance authorize this deposit.
    #[account(seeds = [DEPOSIT_DELEGATE_SEED, source.owner.as_ref(), source.key().as_ref(), note_commitment.as_ref()], bump)]
    pub delegate: UncheckedAccount<'info>,

    /// CHECK: canonical instructions sysvar supplies the preceding Ed25519 verification.
    #[account(address = INSTRUCTIONS_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

struct DepositPermit {
    kind: u8,
    config: Pubkey,
    owner: Pubkey,
    source: Pubkey,
    asset_entry: Pubkey,
    mint: Pubkey,
    token_program: Pubkey,
    target: Pubkey,
    vault: Pubkey,
    funding_root: Pubkey,
    delegate: Pubkey,
    token_id: u32,
    amount: u64,
    note_commitment: [u8; 32],
    expires_at: u64,
}

impl DepositPermit {
    fn digest(&self) -> Hash {
        hashv(&[
            PERMIT_DOMAIN,
            crate::ID.as_ref(),
            &[self.kind],
            self.config.as_ref(),
            self.owner.as_ref(),
            self.source.as_ref(),
            self.asset_entry.as_ref(),
            self.mint.as_ref(),
            self.token_program.as_ref(),
            self.target.as_ref(),
            self.vault.as_ref(),
            self.funding_root.as_ref(),
            self.delegate.as_ref(),
            &self.amount.to_le_bytes(),
            &self.note_commitment,
            &self.expires_at.to_le_bytes(),
        ])
    }

    fn check_allowance(
        &self,
        now: i64,
        current_delegate: COption<Pubkey>,
        allowance: u64,
    ) -> Result<()> {
        let now = u64::try_from(now).map_err(|_| error!(TcapError::FundingAuthorizationExpired))?;
        require!(
            now < self.expires_at,
            TcapError::FundingAuthorizationExpired
        );
        require!(self.amount > 0, TcapError::InvalidDepositAmount);
        require!(
            current_delegate == COption::Some(self.delegate) && allowance >= self.amount,
            TcapError::InvalidDepositPermitDelegate
        );
        Ok(())
    }

    /// Prove the owner approved these exact terms. The permit names the shared root
    /// account, whose address is seeded and bump-checked in the accounts structs, so
    /// it can only act on that canonical root. The permit does not bind the root
    /// value, so the same signature could be replayed in a new transaction. TCAP
    /// therefore refuses a deposit that would repeat the most recently funded leaf.
    fn authorize(
        &self,
        instructions: &AccountInfo,
        funding_root: &TcapFundingMerkleRootV1,
        current_delegate: COption<Pubkey>,
        allowance: u64,
        next_leaf: [u8; 32],
    ) -> Result<()> {
        // This is a narrow safeguard, not global duplicate detection. It refuses a
        // stored permit replayed right after its funded leaf in the shared root.
        require!(
            funding_root.tail_leaf() != Some(next_leaf),
            TcapError::DepositPermitAlreadyRedeemed
        );
        let clock = Clock::get()?;
        self.check_allowance(clock.unix_timestamp, current_delegate, allowance)?;
        require!(
            get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
            TcapError::InvalidDepositPermitVerification
        );
        let current = usize::from(load_current_index_checked(instructions)?);
        let previous = current
            .checked_sub(1)
            .ok_or_else(|| error!(TcapError::InvalidDepositPermitVerification))?;
        let ed25519 = load_instruction_at_checked(previous, instructions)?;
        let digest = self.digest();
        let message = format!("{PERMIT_MESSAGE_PREFIX}{digest}");
        verify_ed25519_instruction(&ed25519, &self.owner, message.as_bytes())
    }
}
fn verify_ed25519_instruction(
    instruction: &Instruction,
    owner: &Pubkey,
    message: &[u8],
) -> Result<()> {
    let message_size = u16::try_from(message.len())
        .map_err(|_| error!(TcapError::InvalidDepositPermitVerification))?
        .to_le_bytes();
    let header = [
        1,
        0,
        48,
        0,
        255,
        255,
        16,
        0,
        255,
        255,
        112,
        0,
        message_size[0],
        message_size[1],
        255,
        255,
    ];
    let data = &instruction.data;
    require!(
        ed25519_program::check_id(&instruction.program_id)
            && instruction.accounts.is_empty()
            && data.len() == 112 + message.len()
            && data[..16] == header
            && data[16..48] == owner.to_bytes()
            && data[112..] == *message,
        TcapError::InvalidDepositPermitVerification
    );
    Ok(())
}

pub(crate) fn fund_native_with_permit(
    ctx: Context<TcapFundWithPermitV1>,
    amount: u64,
    note_commitment: [u8; 32],
    expires_at: u64,
) -> Result<()> {
    let accounts = ctx.accounts;
    let permit = DepositPermit {
        kind: NATIVE_KIND,
        config: accounts.config.key(),
        owner: accounts.source.owner,
        source: accounts.source.key(),
        asset_entry: accounts.asset_entry.key(),
        mint: accounts.mint.key(),
        token_program: accounts.token_program.key(),
        target: accounts.reserve_state.key(),
        token_id: accounts.asset_entry.token_id,
        vault: accounts.vault.key(),
        funding_root: accounts.funding_root.key(),
        delegate: accounts.delegate.key(),
        amount,
        note_commitment,
        expires_at,
    };
    permit.authorize(
        &accounts.instructions.to_account_info(),
        &accounts.funding_root,
        accounts.source.delegate,
        accounts.source.delegated_amount,
        funded_leaf(&note_commitment, permit.token_id, amount)?,
    )?;
    let bump = [ctx.bumps.delegate];
    let signer = [
        DEPOSIT_DELEGATE_SEED,
        permit.owner.as_ref(),
        permit.source.as_ref(),
        permit.note_commitment.as_ref(),
        &bump,
    ];
    fund_native(
        NativeFundingAccounts {
            token_id: accounts.asset_entry.token_id,
            reserve_state: &mut accounts.reserve_state,
            source: &accounts.source,
            vault: &mut accounts.vault,
            mint: &accounts.mint,
            token_program: &accounts.token_program,
            funding_root: &mut accounts.funding_root,
        },
        accounts.delegate.to_account_info(),
        &[&signer],
        amount,
        note_commitment,
    )?;
    Ok(())

}

pub(crate) fn fund_channel_with_permit(
    ctx: Context<FundPrivateChannelWithPermitV1>,
    amount: u64,
    note_commitment: [u8; 32],
    expires_at: u64,
) -> Result<()> {
    let accounts = ctx.accounts;
    let permit = DepositPermit {
        kind: CHANNEL_KIND,
        config: accounts.config.key(),
        owner: accounts.source.owner,
        source: accounts.source.key(),
        asset_entry: accounts.asset_entry.key(),
        mint: accounts.mint.key(),
        token_program: accounts.token_program.key(),
        target: accounts.channel.key(),
        token_id: accounts.asset_entry.token_id,
        vault: accounts.vault.key(),
        funding_root: accounts.funding_root.key(),
        delegate: accounts.delegate.key(),
        amount,
        note_commitment,
        expires_at,
    };
    permit.authorize(
        &accounts.instructions.to_account_info(),
        &accounts.funding_root,
        accounts.source.delegate,
        accounts.source.delegated_amount,
        funded_leaf(&note_commitment, permit.token_id, amount)?,
    )?;
    let bump = [ctx.bumps.delegate];
    let signer = [
        DEPOSIT_DELEGATE_SEED,
        permit.owner.as_ref(),
        permit.source.as_ref(),
        permit.note_commitment.as_ref(),
        &bump,
    ];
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
        accounts.delegate.to_account_info(),
        &[&signer],
        amount,
        note_commitment,
    )?;
    Ok(())

}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::{Discriminator, InstructionData, ToAccountMetas};

    fn statement(kind: u8) -> DepositPermit {
        let key = |index| Pubkey::new_from_array([index; 32]);
        DepositPermit {
            kind,
            config: key(1),
            owner: key(2),
            source: key(3),
            asset_entry: key(4),
            mint: key(5),
            token_program: key(6),
            target: key(7),
            vault: key(8),
            funding_root: key(9),
            delegate: key(10),
            token_id: 7,
            amount: 0x0102_0304_0506_0708,
            note_commitment: [11; 32],
            expires_at: 2_000_000_000,
        }
    }

    #[test]
    fn addresses_and_digests_match_the_sdk_golden_vectors() {
        let mut permit = statement(NATIVE_KIND);
        permit.owner = "GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB"
            .parse()
            .unwrap();
        permit.token_program = anchor_spl::token::ID;
        permit.delegate = Pubkey::find_program_address(
            &[
                DEPOSIT_DELEGATE_SEED,
                permit.owner.as_ref(),
                permit.source.as_ref(),
                permit.note_commitment.as_ref(),
            ],
            &crate::ID,
        )
        .0;
        assert_eq!(
            permit.delegate.to_string(),
            "J7g86FzgMaym2Pf1dAv4Lf4mYLLAr3oPNN996esyLEqY"
        );
        assert_eq!(
            format!("{PERMIT_MESSAGE_PREFIX}{}", permit.digest()),
            "TrustLink Devnet TCAP deposit permit v1\n7Ei6dXdFX1g14q3TQ6TzFp77eMvjdPYJusRHS3pKWHTp"
        );
        permit.kind = CHANNEL_KIND;
        assert_eq!(
            permit.digest().to_string(),
            "HbEdNh5KwwpbAJ7aCgKrVMC6oqbYztaBs5kRauqbKBgT"
        );
        let other_note_delegate = Pubkey::find_program_address(
            &[
                DEPOSIT_DELEGATE_SEED,
                permit.owner.as_ref(),
                permit.source.as_ref(),
                &[12; 32],
            ],
            &crate::ID,
        )
        .0;
        assert!(permit
            .check_allowance(
                permit.expires_at as i64 - 1,
                COption::Some(other_note_delegate),
                permit.amount,
            )
            .is_err());
    }

    #[test]
    fn delegate_and_expiry_require_a_live_sufficient_grant() {
        let permit = statement(NATIVE_KIND);
        let expires_at = permit.expires_at as i64;
        let now = expires_at - 1;
        let delegate = COption::Some(permit.delegate);
        assert!(permit.check_allowance(now, delegate, permit.amount).is_ok());
        assert!(permit.check_allowance(now, delegate, u64::MAX).is_ok());
        assert!(permit
            .check_allowance(expires_at, delegate, permit.amount)
            .is_err());
        assert!(permit
            .check_allowance(expires_at + 1, delegate, permit.amount)
            .is_err());
        assert!(permit
            .check_allowance(now, delegate, permit.amount - 1)
            .is_err());
        assert!(permit
            .check_allowance(now, COption::Some(permit.vault), u64::MAX)
            .is_err());
        assert!(permit
            .check_allowance(now, COption::None, u64::MAX)
            .is_err());
    }

    #[test]
    fn ed25519_precompile_instruction_needs_exact_inline_owner_and_message() {
        let permit = statement(NATIVE_KIND);
        let message = b"TrustLink Devnet TCAP deposit permit v1\n5w48g6xM5uTnC3T5fK1JYDSztr3HMzRWHbPp16wjYQVj";
        let mut data = vec![1, 0, 48, 0, 255, 255, 16, 0, 255, 255, 112, 0];
        data.extend_from_slice(&(message.len() as u16).to_le_bytes());
        data.extend_from_slice(&[255, 255]);
        data.extend_from_slice(permit.owner.as_ref());
        data.extend_from_slice(&[0xa0; 64]);
        data.extend_from_slice(message);
        let valid = Instruction {
            program_id: ed25519_program::ID,
            accounts: vec![],
            data,
        };
        assert!(verify_ed25519_instruction(&valid, &permit.owner, message).is_ok());
        assert!(verify_ed25519_instruction(&valid, &permit.source, message).is_err());
        let mut wrong_program = valid.clone();
        wrong_program.program_id = crate::ID;
        assert!(verify_ed25519_instruction(&wrong_program, &permit.owner, message).is_err());
        for index in [0, 1, 2, 4, 6, 8, 10, 12, 14, 112] {
            let mut invalid = valid.clone();
            invalid.data[index] ^= 1;
            assert!(verify_ed25519_instruction(&invalid, &permit.owner, message).is_err());
        }
        let mut trailing = valid;
        trailing.data.push(0);
        assert!(verify_ed25519_instruction(&trailing, &permit.owner, message).is_err());
    }

    #[test]
    fn permit_instruction_wire_matches_the_pinned_layout() {
        let permit = statement(NATIVE_KIND);
        let native = crate::instruction::TcapFundWithPermitV1 {
            amount: permit.amount,
            note_commitment: permit.note_commitment,
            expires_at: permit.expires_at,
        }
        .data();
        let channel = crate::instruction::FundPrivateChannelWithPermitV1 {
            amount: permit.amount,
            note_commitment: permit.note_commitment,
            expires_at: permit.expires_at,
        }
        .data();
        assert_eq!(native.len(), 56);
        assert_eq!(
            &native[..8],
            &hashv(&[b"global:tcap_fund_with_permit_v1"]).to_bytes()[..8]
        );
        assert_eq!(
            &channel[..8],
            &hashv(&[b"global:fund_private_channel_with_permit_v1"]).to_bytes()[..8]
        );
        assert_eq!(&native[8..], &channel[8..]);
        assert_eq!(&native[8..16], &permit.amount.to_le_bytes());
        assert_eq!(&native[16..48], &permit.note_commitment);
        assert_eq!(&native[48..], &permit.expires_at.to_le_bytes());
    }

    #[test]
    fn both_routes_use_identical_account_order_and_only_the_payer_signs() {
        let keys: [Pubkey; 12] =
            core::array::from_fn(|index| Pubkey::new_from_array([index as u8; 32]));
        let [payer, config, asset_entry, target, source, vault, mint, token_program, funding_root, delegate, instructions, system_program] =
            keys;
        let native = crate::accounts::TcapFundWithPermitV1 {
            payer,
            config,
            asset_entry,
            reserve_state: target,
            source,
            vault,
            mint,
            token_program,
            funding_root,
            delegate,
            instructions,
            system_program,
        }
        .to_account_metas(None);
        let channel = crate::accounts::FundPrivateChannelWithPermitV1 {
            payer,
            config,
            asset_entry,
            channel: target,
            source,
            vault,
            mint,
            token_program,
            funding_root,
            delegate,
            instructions,
            system_program,
        }
        .to_account_metas(None);
        assert_eq!(native, channel);
        for (index, meta) in native.iter().enumerate() {
            assert_eq!(meta.pubkey, keys[index]);
            assert_eq!(meta.is_signer, index == 0);
            // The root is writable so its history entry can carry the tail leaf.\n        assert_eq!(meta.is_writable, [0, 3, 4, 5, 8, 9, 10].contains(&index));
        }
        assert_eq!(native.len(), keys.len());
    }
}
