use anchor_lang::prelude::*;

declare_id!("prmgX7NtgaLgnvjnMqFBo4GS1SdRvD7BGv8hZEzEs3m");

#[program]
pub mod prm {
    use super::*;

    pub fn ping(_ctx: Context<Ping>) -> Result<()> {
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Ping {}