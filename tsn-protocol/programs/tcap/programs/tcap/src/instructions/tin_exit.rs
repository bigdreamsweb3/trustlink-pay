use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    hash::{hash, hashv},
    instruction::{AccountMeta, Instruction},
    program::invoke,
    sysvar::instructions::{load_current_index_checked, load_instruction_at_checked},
};
use anchor_spl::{
    associated_token::get_associated_token_address_with_program_id,
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};

use crate::{
    asset_governance::{
        TcapAssetApprovalStatusV2, TcapAssetGovernancePolicyV2, TcapAssetOperationalStatusV2,
    },
    authority::*,
    error::TcapError,
    instructions::debit_gpru_memo_v1::{
        read_tin_debit_u64, TIN_DEBIT_GPRU_PROGRAM_ID, TIN_DEBIT_TIP_PROGRAM_ID,
        TIN_DEBIT_TSN_PROGRAM_ID,
    },
    native_exit_backing::{plan_tin_exit_backing, write_tin_exit_backing},
    private_epoch::scalar,
    state::*,
};

const EXIT_VERIFIER_SEED: &[u8] = b"gpru:tin-exit-verifier:v1";
const MEMO_PROGRAM: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const MEMO_PREFIX: &[u8] = b"TSN_GPRU_TIN_EXIT_MEMO_V1:";

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TcapHiddenHeadTinExitProofV1 {
    pub public_inputs: [[u8; 32]; 21],
    pub proof_a: [u8; 64],
    pub proof_b: [u8; 128],
    pub proof_c: [u8; 64],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TinExitArgsV1 {
    pub authorization_digest: [u8; 32],
    pub destination_owner: Pubkey,
    pub proof: TcapHiddenHeadTinExitProofV1,
}

#[derive(Accounts)]
pub struct TinExitV1<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [TCAP_GLOBAL_CONFIG_SEED], bump = config.bump, constraint = !config.paused @ TcapError::ProtocolPaused)]
    pub config: Box<Account<'info, TcapGlobalConfigV1>>,
    #[account(mut, seeds = [TCAP_COMMITMENT_ROOT_SEED], bump = commitment_root.bump,
        address = config.commitment_root_state @ TcapError::InvalidPda,
        constraint = !commitment_root.paused @ TcapError::ProtocolPaused)]
    pub commitment_root: Box<Account<'info, TcapCommitmentRootStateV1>>,
    #[account(seeds = [TCAP_ASSET_ENTRY_SEED, asset_entry.registry.as_ref(), token_program.key().as_ref(), mint.key().as_ref()],
        bump = asset_entry.bump, constraint = asset_entry.registry == config.asset_registry @ TcapError::InvalidPda,
        constraint = asset_entry.asset.mint == mint.key() && asset_entry.asset.token_program == token_program.key() @ TcapError::WrongAsset)]
    pub asset_entry: Box<Account<'info, TcapAssetEntryV1>>,
    #[account(mut, seeds = [TCAP_RESERVE_STATE_SEED, asset_entry.key().as_ref()], bump = reserve_state.bump,
        address = asset_entry.reserve_state @ TcapError::InvalidReserve,
        constraint = reserve_state.asset_entry == asset_entry.key() @ TcapError::InvalidReserve,
        constraint = !reserve_state.paused @ TcapError::AssetUnavailable)]
    pub reserve_state: Box<Account<'info, TcapReserveStateV1>>,
    /// CHECK: executable authorization program pinned to TSNP and the configuration.
    #[account(executable, address = TIN_DEBIT_TSN_PROGRAM_ID, constraint = tsn_program.key() == config.approved_tsn_program @ TcapError::InvalidTsnProgram)]
    pub tsn_program: UncheckedAccount<'info>,
    /// CHECK: digest-scoped CPI signer, authenticated after recomputing the digest.
    pub tsn_authorization_signer: UncheckedAccount<'info>,
    /// CHECK: address, owner, layout and current TIP root checked in GPRU.
    pub tip_route_root: UncheckedAccount<'info>,
    /// CHECK: canonical exit verifier PDA checked here and with its layout in GPRU.
    pub tin_exit_verifier: UncheckedAccount<'info>,
    /// CHECK: pinned instructions sysvar.
    #[account(address = anchor_lang::solana_program::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
    /// CHECK: the exact executable GPRU program.
    #[account(executable, address = TIN_DEBIT_GPRU_PROGRAM_ID)]
    pub gpru_program: UncheckedAccount<'info>,
    #[account(seeds = [TCAP_ASSET_GOVERNANCE_POLICY_SEED, asset_entry.key().as_ref()], bump = governance_policy.bump,
        constraint = governance_policy.asset_entry == asset_entry.key() && governance_policy.registry == asset_entry.registry @ TcapError::InvalidAssetPolicy)]
    pub governance_policy: Box<Account<'info, TcapAssetGovernancePolicyV2>>,
    /// CHECK: canonical vault authority PDA, with the expected reserve and asset bindings.
    #[account(seeds = [TCAP_RESERVE_AUTHORITY_SEED, asset_entry.key().as_ref()], bump = reserve_state.reserve_authority_bump,
        address = reserve_state.reserve_authority @ TcapError::InvalidReserve,
        constraint = reserve_authority.key() == asset_entry.reserve_authority @ TcapError::InvalidReserve)]
    pub reserve_authority: UncheckedAccount<'info>,
    #[account(mut, address = asset_entry.future_vault @ TcapError::ReserveVaultUnavailable,
        constraint = vault.key() == reserve_state.future_vault @ TcapError::InvalidReserve,
        token::mint = mint, token::authority = reserve_authority, token::token_program = token_program)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

fn destination_commitment(
    token_program: &Pubkey,
    mint: &Pubkey,
    owner: &Pubkey,
    account: &Pubkey,
) -> [u8; 32] {
    scalar(
        hashv(&[
            b"TSN_GPRU_TIN_EXIT_DESTINATION_V1\0",
            token_program.as_ref(),
            mint.as_ref(),
            owner.as_ref(),
            account.as_ref(),
        ])
        .to_bytes(),
    )
}

fn validate_memo(memo: &Instruction, authority: Pubkey, inputs: &[[u8; 32]; 21]) -> Result<()> {
    require!(
        memo.program_id == MEMO_PROGRAM
            && memo.accounts.len() == 1
            && memo.accounts[0].pubkey == authority
            && memo.accounts[0].is_signer
            && !memo.accounts[0].is_writable
            && scalar(hash(&memo.data).to_bytes()) == inputs[14],
        TcapError::InvalidTipAuthorization
    );
    let encoded = memo
        .data
        .strip_prefix(MEMO_PREFIX)
        .ok_or(TcapError::InvalidTipAuthorization)?;
    require!(encoded.len() == 555, TcapError::InvalidTipAuthorization);
    let mut record = Vec::with_capacity(416);
    let mut bits = 0u32;
    let mut count = 0;
    for &byte in encoded {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return err!(TcapError::InvalidTipAuthorization),
        };
        bits = (bits << 6) | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            record.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    require!(
        record.len() == 416 && count == 2 && bits == 0 && record[..2] == [1, 0],
        TcapError::InvalidTipAuthorization
    );
    for (offset, input) in [
        (2, 15),
        (34, 16),
        (66, 17),
        (98, 12),
        (130, 18),
        (162, 19),
        (194, 20),
    ] {
        require!(
            record[offset..offset + 32] == inputs[input],
            TcapError::InvalidTipAuthorization
        );
    }
    Ok(())
}

fn verify_payout_statement(accounts: &TinExitV1, args: &TinExitArgsV1) -> Result<()> {
    let p = &args.proof.public_inputs;
    let mint = accounts.mint.key();
    let token_program = accounts.token_program.key();
    let destination = accounts.destination.key();
    require!(
        args.destination_owner != Pubkey::default()
            && args.destination_owner != accounts.reserve_authority.key()
            && args.destination_owner == accounts.destination.owner
            && destination != accounts.vault.key()
            && destination
                == get_associated_token_address_with_program_id(
                    &args.destination_owner,
                    &mint,
                    &token_program
                )
            && p[9]
                == destination_commitment(
                    &token_program,
                    &mint,
                    &args.destination_owner,
                    &destination
                ),
        TcapError::InvalidTipAuthorization
    );
    let verifier = accounts.tin_exit_verifier.key();
    require_keys_eq!(
        verifier,
        Pubkey::find_program_address(&[EXIT_VERIFIER_SEED], &TIN_DEBIT_GPRU_PROGRAM_ID).0,
        TcapError::InvalidPda
    );
    let context: Vec<u8> = [
        TIN_DEBIT_TSN_PROGRAM_ID,
        crate::ID,
        TIN_DEBIT_GPRU_PROGRAM_ID,
        TIN_DEBIT_TIP_PROGRAM_ID,
        accounts.commitment_root.key(),
        accounts.asset_entry.key(),
        accounts.reserve_state.key(),
        accounts.tip_route_root.key(),
        verifier,
    ]
    .iter()
    .flat_map(|key| key.to_bytes())
    .collect();
    let digest = hashv(&[
        b"TSN_GPRU_TIN_EXIT_AUTHORIZATION_V1\0",
        &context,
        &p.concat(),
    ])
    .to_bytes();
    require!(
        p[4] == scalar(hashv(&[b"TSN_GPRU_TCAP_TIN_EXIT_CONTEXT_V1\0", &context]).to_bytes())
            && args.authorization_digest == digest
            && accounts.tsn_authorization_signer.is_signer
            && accounts.tsn_authorization_signer.key()
                == derive_tsn_authorization_signer(&TIN_DEBIT_TSN_PROGRAM_ID, &digest).0,
        TcapError::InvalidTsnAuthorizationSigner
    );
    let instructions = accounts.instructions.to_account_info();
    let index = usize::from(load_current_index_checked(&instructions)?);
    let outer = load_instruction_at_checked(index, &instructions)?;
    require!(
        outer.program_id == TIN_DEBIT_TSN_PROGRAM_ID
            && outer.data.get(..8) == Some(&hash(b"global:tin_exit_v1").to_bytes()[..8])
            && outer.data[8..] == args.try_to_vec()?
            && outer.accounts.first().is_some_and(
                |account| account.is_signer && account.pubkey == accounts.authority.key()
            ),
        TcapError::InvalidTsnAuthorizationSigner
    );
    validate_memo(
        &load_instruction_at_checked(index + 1, &instructions)?,
        accounts.authority.key(),
        p,
    )?;
    require!(
        load_instruction_at_checked(index + 2, &instructions).is_err(),
        TcapError::InvalidTipAuthorization
    );
    Ok(())
}

fn verify_proof(accounts: &TinExitV1, proof: &TcapHiddenHeadTinExitProofV1) -> Result<()> {
    let mut data = hash(b"global:verify_hidden_head_tin_exit_v1").to_bytes()[..8].to_vec();
    data.extend_from_slice(&proof.try_to_vec()?);
    let ix = Instruction {
        program_id: TIN_DEBIT_GPRU_PROGRAM_ID,
        data,
        accounts: [
            accounts.tip_route_root.key(),
            accounts.commitment_root.key(),
            accounts.tin_exit_verifier.key(),
        ]
        .into_iter()
        .map(|key| AccountMeta::new_readonly(key, false))
        .collect(),
    };
    invoke(
        &ix,
        &[
            accounts.tip_route_root.to_account_info(),
            accounts.commitment_root.to_account_info(),
            accounts.tin_exit_verifier.to_account_info(),
            accounts.gpru_program.to_account_info(),
        ],
    )?;
    Ok(())
}

pub fn handler(ctx: Context<TinExitV1>, args: TinExitArgsV1) -> Result<()> {
    let accounts = ctx.accounts;
    let p = &args.proof.public_inputs;
    let asset = &accounts.asset_entry;
    let policy = &accounts.governance_policy;
    let reserve = &accounts.reserve_state;
    require!(
        accounts.config.version == crate::TCAP_STATE_VERSION_V1
            && accounts.config.protocol_version == 1
            && asset.version == crate::TCAP_STATE_VERSION_V1
            && asset.protocol_version == 1
            && reserve.version == crate::TCAP_STATE_VERSION_V1
            && reserve.protocol_version == 1
            && asset.token_id > 0
            && u64::from(asset.token_id) == read_tin_debit_u64(&p[5])?
            && asset.status == TcapAssetStatusV1::Active
            && asset.risk_state == TcapRiskStateV1::Approved
            && !asset.paused
            && !asset.deprecated
            && asset.decimals == accounts.mint.decimals
            && policy.public_exit_enabled
            && policy.reserve_initialized
            && policy.vault_initialized
            && !policy.deprecated_irreversible
            && policy.approval_status == TcapAssetApprovalStatusV2::Approved
            && policy.operational_status == TcapAssetOperationalStatusV2::Active
            && policy.mint == accounts.mint.key()
            && policy.token_program == accounts.token_program.key(),
        TcapError::AssetUnavailable
    );
    verify_payout_statement(accounts, &args)?;
    let amount = read_tin_debit_u64(&p[8])?;
    let (backing, pending_spent) = plan_tin_exit_backing(reserve, amount)?;
    let settled_spent = amount
        .checked_sub(pending_spent)
        .ok_or(TcapError::ArithmeticOverflow)?;
    let pending_after = reserve
        .pending_liabilities
        .checked_sub(pending_spent)
        .ok_or(TcapError::InvalidReserveLiability)?;
    let settled_after = reserve
        .settled_confidential_liabilities
        .checked_sub(settled_spent)
        .ok_or(TcapError::InvalidReserveLiability)?;
    let liabilities = reserve
        .total_liabilities()
        .ok_or(TcapError::ArithmeticOverflow)?;
    require!(
        reserve.actual_assets == accounts.vault.amount && reserve.actual_assets >= liabilities,
        TcapError::InvalidReserveLiability
    );
    let vault_after = accounts
        .vault
        .amount
        .checked_sub(amount)
        .ok_or(TcapError::InvalidReserveLiability)?;
    let destination_after = accounts
        .destination
        .amount
        .checked_add(amount)
        .ok_or(TcapError::ArithmeticOverflow)?;
    let next_sequence = accounts
        .commitment_root
        .sequence
        .checked_add(1)
        .ok_or(TcapError::ArithmeticOverflow)?;
    let next_version = accounts
        .commitment_root
        .root_version
        .checked_add(1)
        .ok_or(TcapError::ArithmeticOverflow)?;

    verify_proof(accounts, &args.proof)?;
    let asset_key = accounts.asset_entry.key();
    let bump = [accounts.reserve_state.reserve_authority_bump];
    let seeds: &[&[u8]] = &[TCAP_RESERVE_AUTHORITY_SEED, asset_key.as_ref(), &bump];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            accounts.token_program.to_account_info(),
            TransferChecked {
                from: accounts.vault.to_account_info(),
                to: accounts.destination.to_account_info(),
                mint: accounts.mint.to_account_info(),
                authority: accounts.reserve_authority.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        accounts.mint.decimals,
    )?;
    accounts.vault.reload()?;
    accounts.destination.reload()?;
    require!(
        accounts.vault.amount == vault_after && accounts.destination.amount == destination_after,
        TcapError::UnexpectedTokenBalanceDelta
    );

    let reserve = &mut accounts.reserve_state;
    write_tin_exit_backing(&reserve.to_account_info(), backing)?;
    reserve.actual_assets = vault_after;
    reserve.pending_liabilities = pending_after;
    reserve.settled_confidential_liabilities = settled_after;
    let root = &mut accounts.commitment_root;
    root.previous_root = root.current_root;
    root.current_root = p[1];
    root.sequence = next_sequence;
    root.root_version = next_version;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_memo_binds_mother_and_recovery_fields() {
        let authority = Pubkey::new_unique();
        let mut data = MEMO_PREFIX.to_vec();
        data.extend_from_slice(b"AQAA");
        data.resize(MEMO_PREFIX.len() + 555, b'A');
        let mut memo = Instruction {
            program_id: MEMO_PROGRAM,
            accounts: vec![AccountMeta::new_readonly(authority, true)],
            data,
        };
        let mut inputs = [[0; 32]; 21];
        inputs[14] = scalar(hash(&memo.data).to_bytes());
        assert!(validate_memo(&memo, authority, &inputs).is_ok());
        assert!(validate_memo(&memo, Pubkey::new_unique(), &inputs).is_err());
        inputs[15][31] = 1;
        assert!(validate_memo(&memo, authority, &inputs).is_err());
        inputs[15][31] = 0;
        *memo.data.last_mut().unwrap() = b'B';
        inputs[14] = scalar(hash(&memo.data).to_bytes());
        assert!(validate_memo(&memo, authority, &inputs).is_err());
    }

    #[test]
    fn destination_commitment_binds_token_program_mint_owner_and_account() {
        let addresses = [
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        ];
        let expected =
            destination_commitment(&addresses[0], &addresses[1], &addresses[2], &addresses[3]);
        for index in 0..addresses.len() {
            let mut different = addresses;
            different[index] = Pubkey::new_unique();
            assert_ne!(
                expected,
                destination_commitment(&different[0], &different[1], &different[2], &different[3])
            );
        }
    }
}
