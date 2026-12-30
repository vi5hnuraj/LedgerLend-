#![no_std]
//! LedgerLend Lending Pool — Stellar-native lending market with XLM and USDC.
//!
//! * Users supply XLM and/or USDC. Both can be enabled as collateral.
//! * Users borrow USDC against their collateral.
//! * XLM collateral is valued with a price read from the **LedgerVM price
//!   contract** (a SEP-40 oracle backed by RISC Zero Groth16 proofs of Stellar
//!   ledger data). The pool calls `fresh_price()` on LedgerVM; if there is no
//!   fresh, proof-verified price the call aborts and no borrow, withdraw or
//!   liquidation can use a stale or unverified price.
//! * USDC is valued at its $1 peg for account math.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, vec, Address, BytesN, Env, String,
    Symbol, Vec,
};

// ── Risk parameters (basis points) ──────────────────────────────────────────
pub const BPS: i128 = 10_000;
/// Price scale of LedgerVM prices: 14 decimals.
pub const PRICE_SCALE: i128 = 100_000_000_000_000;
/// Index scale (1e18) for interest-bearing balances.
pub const INDEX_SCALE: i128 = 1_000_000_000_000_000_000;
pub const SECONDS_PER_YEAR: i128 = 31_536_000;

pub const XLM_LTV_BPS: i128 = 6_500;
pub const XLM_LIQ_THRESHOLD_BPS: i128 = 7_500;
pub const XLM_LIQ_BONUS_BPS: i128 = 500;

pub const USDC_LTV_BPS: i128 = 8_000;
pub const USDC_LIQ_THRESHOLD_BPS: i128 = 8_500;
pub const USDC_LIQ_BONUS_BPS: i128 = 500;

/// USDC is a dollar stablecoin: account math values 1 USDC = $1 (14 decimals).
pub const USDC_PRICE: i128 = PRICE_SCALE;

/// Interest rate model for the USDC borrow market (annualised, bps).
pub const BASE_BORROW_APR_BPS: i128 = 200; // 2% at 0% utilisation
pub const APR_SLOPE_DIVISOR: i128 = 5; // +20% at 100% utilisation

/// Defense in depth: the pool also rejects a LedgerVM price whose TWAP and
/// VWAP differ by more than 10% (LedgerVM's own contract limit is tighter).
pub const MAX_TWAP_VWAP_DEVIATION_BPS: i128 = 1_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    Unauthorized = 2,
    InvalidAmount = 3,
    InsufficientBalance = 4,
    InsufficientCollateral = 5,
    InsufficientLiquidity = 6,
    HealthyAccount = 7,
    NoDebt = 8,
    PriceUnavailable = 9,
    SelfLiquidation = 10,
    ZeroAddress = 11,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Asset {
    Xlm = 0,
    Usdc = 1,
}

/// Mirror of LedgerVM's `Price` struct (contracts/price_consumer in LedgerVM).
/// `twap` and `vwap` have 14 decimals; volumes are in 1e-7 units.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LedgerVmPrice {
    pub twap: i128,
    pub vwap: i128,
    pub start_ms: u64,
    pub end_ms: u64,
    pub start_ledger: u32,
    pub end_ledger: u32,
    pub trade_count: u32,
    pub base_volume: u128,
    pub quote_volume: u128,
    pub checkpoint_id: BytesN<32>,
    pub journal_digest: BytesN<32>,
    pub accepted_at: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    /// LedgerVM SEP-40 price contract for XLM/USDC.
    pub oracle: Address,
    /// Stellar Asset Contract (or token contract) for XLM.
    pub xlm: Address,
    /// Stellar Asset Contract for USDC.
    pub usdc: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PricePoint {
    /// XLM price in USDC, 14 decimals (LedgerVM TWAP).
    pub xlm_price: i128,
    pub xlm_twap: i128,
    pub xlm_vwap: i128,
    pub start_ms: u64,
    pub end_ms: u64,
    pub start_ledger: u32,
    pub end_ledger: u32,
    pub trade_count: u32,
    pub journal_digest: BytesN<32>,
    pub accepted_at: u32,
    pub oracle: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reserve {
    pub asset: Asset,
    pub symbol: String,
    pub token: Address,
    pub total_supplied: i128,
    pub total_borrowed: i128,
    pub supply_apr_bps: u32,
    pub borrow_apr_bps: u32,
    pub ltv_bps: u32,
    pub liq_threshold_bps: u32,
    pub liq_bonus_bps: u32,
    pub collateral_only: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Account {
    pub xlm_supplied: i128,
    pub usdc_supplied: i128,
    pub xlm_collateral: bool,
    pub usdc_collateral: bool,
    /// Value of enabled collateral, USD with 7 decimals.
    pub collateral_value: i128,
    /// Collateral value weighted by each asset's liquidation threshold.
    pub weighted_collateral: i128,
    /// USDC debt, 7 decimals.
    pub debt: i128,
    /// Remaining USDC borrow capacity, 7 decimals.
    pub borrow_power: i128,
    /// Health factor, 1e18 scale. `i128::MAX` when there is no debt.
    pub health: i128,
}

#[contracttype]
pub enum DataKey {
    Config,
    XlmIndex,
    UsdcIndex,
    BorrowIndex,
    TotalXlm,
    TotalUsdc,
    TotalDebt,
    LastAccrual,
    Supply(Address, Asset),
    Borrow(Address),
    Collateral(Address, Asset),
}

fn config(env: &Env) -> Result<Config, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(Error::NotInitialized)
}

fn get_i128(env: &Env, key: &DataKey) -> i128 {
    env.storage().persistent().get(&key).unwrap_or(0)
}

fn set_i128(env: &Env, key: &DataKey, value: i128) {
    env.storage().persistent().set(&key, &value);
}

fn supply_index(env: &Env, asset: Asset) -> i128 {
    match asset {
        // XLM is collateral-only: supplied XLM does not earn interest.
        Asset::Xlm => INDEX_SCALE,
        Asset::Usdc => env
            .storage()
            .persistent()
            .get(&DataKey::UsdcIndex)
            .unwrap_or(INDEX_SCALE),
    }
}

fn borrow_index(env: &Env) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::BorrowIndex)
        .unwrap_or(INDEX_SCALE)
}

fn total_key(asset: Asset) -> DataKey {
    match asset {
        Asset::Xlm => DataKey::TotalXlm,
        Asset::Usdc => DataKey::TotalUsdc,
    }
}

fn token_for(env: &Env, asset: Asset) -> Result<Address, Error> {
    let cfg = config(env)?;
    Ok(match asset {
        Asset::Xlm => cfg.xlm,
        Asset::Usdc => cfg.usdc,
    })
}

/// Current USDC market utilisation in bps (0..=10_000).
fn util_bps(env: &Env) -> i128 {
    let total_supply = get_i128(env, &DataKey::TotalUsdc);
    let total_debt = get_i128(env, &DataKey::TotalDebt);
    if total_supply <= 0 {
        return 0;
    }
    (total_debt * BPS / total_supply).clamp(0, BPS)
}

fn borrow_apr_bps_at(util: i128) -> i128 {
    BASE_BORROW_APR_BPS + util / APR_SLOPE_DIVISOR
}

fn supply_apr_bps_at(util: i128) -> i128 {
    borrow_apr_bps_at(util) * util / BPS
}

/// Accrue USDC borrower interest into the indices and totals.
fn accrue(env: &Env) -> Result<(), Error> {
    let now = env.ledger().timestamp();
    let last: u64 = env
        .storage()
        .instance()
        .get(&DataKey::LastAccrual)
        .unwrap_or(now);
    if now <= last {
        return Ok(());
    }
    let total_debt = get_i128(env, &DataKey::TotalDebt);
    let total_usdc = get_i128(env, &DataKey::TotalUsdc);
    if total_debt > 0 && total_usdc > 0 {
        let util = util_bps(env);
        let apr = borrow_apr_bps_at(util);
        let dt = (now - last) as i128;
        let interest = total_debt * apr * dt / (BPS * SECONDS_PER_YEAR);
        if interest > 0 {
            let bi = borrow_index(env);
            set_i128(env, &DataKey::BorrowIndex, bi + bi * interest / total_debt);
            let si = supply_index(env, Asset::Usdc);
            set_i128(env, &DataKey::UsdcIndex, si + si * interest / total_usdc);
            set_i128(env, &DataKey::TotalDebt, total_debt + interest);
            set_i128(env, &DataKey::TotalUsdc, total_usdc + interest);
        }
    }
    env.storage().instance().set(&DataKey::LastAccrual, &now);
    Ok(())
}

/// Read the proof-verified XLM/USDC price from the LedgerVM contract.
/// Reverts if LedgerVM has no fresh price (stale or missing proof).
fn read_price(env: &Env) -> Result<PricePoint, Error> {
    let cfg = config(env)?;
    let price: LedgerVmPrice = env.invoke_contract(
        &cfg.oracle,
        &Symbol::new(env, "fresh_price"),
        vec![env],
    );
    if price.twap <= 0 || price.vwap <= 0 {
        return Err(Error::PriceUnavailable);
    }
    // Cross-check TWAP against VWAP as an extra guard.
    let diff = if price.twap > price.vwap {
        price.twap - price.vwap
    } else {
        price.vwap - price.twap
    };
    if diff * BPS > price.vwap * MAX_TWAP_VWAP_DEVIATION_BPS {
        return Err(Error::PriceUnavailable);
    }
    Ok(PricePoint {
        xlm_price: price.twap,
        xlm_twap: price.twap,
        xlm_vwap: price.vwap,
        start_ms: price.start_ms,
        end_ms: price.end_ms,
        start_ledger: price.start_ledger,
        end_ledger: price.end_ledger,
        trade_count: price.trade_count,
        journal_digest: price.journal_digest,
        accepted_at: price.accepted_at,
        oracle: cfg.oracle,
    })
}

fn supply_shares(env: &Env, user: &Address, asset: Asset) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Supply(user.clone(), asset))
        .unwrap_or(0)
}

fn supply_balance(env: &Env, user: &Address, asset: Asset) -> i128 {
    supply_shares(env, user, asset) * supply_index(env, asset) / INDEX_SCALE
}

fn debt_shares(env: &Env, user: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Borrow(user.clone()))
        .unwrap_or(0)
}

fn debt_of(env: &Env, user: &Address) -> i128 {
    debt_shares(env, user) * borrow_index(env) / INDEX_SCALE
}

fn collateral_enabled(env: &Env, user: &Address, asset: Asset) -> bool {
    env.storage()
        .persistent()
        .get(&DataKey::Collateral(user.clone(), asset))
        .unwrap_or(false)
}

fn price_for(asset: Asset, xlm_price: i128) -> i128 {
    match asset {
        Asset::Xlm => xlm_price,
        Asset::Usdc => USDC_PRICE,
    }
}

fn value_usd(amount: i128, price: i128) -> i128 {
    // amount has 7 decimals, price has 14 decimals → USD value with 7 decimals.
    amount * price / PRICE_SCALE
}

fn ltv_bps(asset: Asset) -> i128 {
    match asset {
        Asset::Xlm => XLM_LTV_BPS,
        Asset::Usdc => USDC_LTV_BPS,
    }
}

fn liq_threshold_bps(asset: Asset) -> i128 {
    match asset {
        Asset::Xlm => XLM_LIQ_THRESHOLD_BPS,
        Asset::Usdc => USDC_LIQ_THRESHOLD_BPS,
    }
}

fn liq_bonus_bps(asset: Asset) -> i128 {
    match asset {
        Asset::Xlm => XLM_LIQ_BONUS_BPS,
        Asset::Usdc => USDC_LIQ_BONUS_BPS,
    }
}

/// Compute account state given optional overrides (used by withdraw / toggle).
fn compute_account(
    env: &Env,
    user: &Address,
    xlm_price: i128,
    override_xlm: Option<(i128, bool)>,
    override_usdc: Option<(i128, bool)>,
) -> Account {
    let xlm_bal = override_xlm
        .map(|(b, _)| b)
        .unwrap_or_else(|| supply_balance(env, user, Asset::Xlm));
    let usdc_bal = override_usdc
        .map(|(b, _)| b)
        .unwrap_or_else(|| supply_balance(env, user, Asset::Usdc));
    let xlm_coll = override_xlm
        .map(|(_, c)| c)
        .unwrap_or_else(|| collateral_enabled(env, user, Asset::Xlm));
    let usdc_coll = override_usdc
        .map(|(_, c)| c)
        .unwrap_or_else(|| collateral_enabled(env, user, Asset::Usdc));

    let debt = debt_of(env, user);
    let mut collateral_value = 0i128;
    let mut weighted = 0i128;
    let mut power = 0i128;

    if xlm_coll {
        let v = value_usd(xlm_bal, price_for(Asset::Xlm, xlm_price));
        collateral_value += v;
        weighted += v * liq_threshold_bps(Asset::Xlm) / BPS;
        power += v * ltv_bps(Asset::Xlm) / BPS;
    }
    if usdc_coll {
        let v = value_usd(usdc_bal, price_for(Asset::Usdc, xlm_price));
        collateral_value += v;
        weighted += v * liq_threshold_bps(Asset::Usdc) / BPS;
        power += v * ltv_bps(Asset::Usdc) / BPS;
    }

    let health = if debt == 0 {
        i128::MAX
    } else {
        weighted * INDEX_SCALE / debt
    };
    let borrow_power = (power - debt).max(0);

    Account {
        xlm_supplied: xlm_bal,
        usdc_supplied: usdc_bal,
        xlm_collateral: xlm_coll,
        usdc_collateral: usdc_coll,
        collateral_value,
        weighted_collateral: weighted,
        debt,
        borrow_power,
        health,
    }
}

#[contract]
pub struct LendingPool;

#[contractimpl]
impl LendingPool {
    pub fn __constructor(
        env: Env,
        admin: Address,
        oracle: Address,
        xlm: Address,
        usdc: Address,
    ) -> Result<(), Error> {
        env.storage().instance().set(
            &DataKey::Config,
            &Config { admin, oracle, xlm, usdc },
        );
        env.storage().persistent().set(&DataKey::XlmIndex, &INDEX_SCALE);
        env.storage().persistent().set(&DataKey::UsdcIndex, &INDEX_SCALE);
        env.storage().persistent().set(&DataKey::BorrowIndex, &INDEX_SCALE);
        env.storage()
            .instance()
            .set(&DataKey::LastAccrual, &env.ledger().timestamp());
        Ok(())
    }

    /// Point the pool at a new LedgerVM price contract (e.g. after quorum or
    /// guest changes). Admin only: whoever can change the oracle can change
    /// prices, so this key should be a multisig / timelock in production.
    pub fn set_oracle(env: Env, new_oracle: Address) -> Result<(), Error> {
        let mut cfg = config(&env)?;
        cfg.admin.require_auth();
        cfg.oracle = new_oracle;
        env.storage().instance().set(&DataKey::Config, &cfg);
        Ok(())
    }

    pub fn config(env: Env) -> Result<Config, Error> {
        config(&env)
    }

    /// Latest proof-verified XLM/USDC price from LedgerVM.
    pub fn price(env: Env) -> Result<PricePoint, Error> {
        read_price(&env)
    }

    // ── User actions ────────────────────────────────────────────────────────

    /// Supply `amount` (7 decimals) of an asset to the pool. Supply does not
    /// enable collateral automatically; call `set_collateral` for that.
    pub fn supply(env: Env, user: Address, asset: Asset, amount: i128) -> Result<i128, Error> {
        user.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        accrue(&env)?;
        let token_addr = token_for(&env, asset)?;
        let index = supply_index(&env, asset);
        let shares = amount * INDEX_SCALE / index;
        if shares <= 0 {
            return Err(Error::InvalidAmount);
        }
        token::Client::new(&env, &token_addr).transfer(
            &user,
            &env.current_contract_address(),
            &amount,
        );
        let prev = supply_shares(&env, &user, asset);
        env.storage()
            .persistent()
            .set(&DataKey::Supply(user.clone(), asset), &(prev + shares));
        let tk = total_key(asset);
        set_i128(&env, &tk, get_i128(&env, &tk) + amount);
        Ok(prev + shares)
    }

    /// Withdraw supplied assets. Reverts if the withdrawal would leave an open
    /// debt under-collateralised or if the pool lacks liquidity.
    pub fn withdraw(env: Env, user: Address, asset: Asset, amount: i128) -> Result<i128, Error> {
        user.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        accrue(&env)?;
        let balance = supply_balance(&env, &user, asset);
        if amount > balance {
            return Err(Error::InsufficientBalance);
        }
        // Health only matters when the account has debt. Without debt, a
        // withdrawal can never make the account unsafe, so it does not need
        // the oracle and stays available while the price is stale.
        if debt_of(&env, &user) > 0 {
            let price = read_price(&env)?;
            let new_bal = balance - amount;
            let acc = match asset {
                Asset::Xlm => compute_account(
                    &env,
                    &user,
                    price.xlm_price,
                    Some((new_bal, collateral_enabled(&env, &user, Asset::Xlm))),
                    None,
                ),
                Asset::Usdc => compute_account(
                    &env,
                    &user,
                    price.xlm_price,
                    None,
                    Some((new_bal, collateral_enabled(&env, &user, Asset::Usdc))),
                ),
            };
            if acc.health < INDEX_SCALE {
                return Err(Error::InsufficientCollateral);
            }
        }
        let token_addr = token_for(&env, asset)?;
        let available = token::Client::new(&env, &token_addr)
            .balance(&env.current_contract_address());
        if available < amount {
            return Err(Error::InsufficientLiquidity);
        }
        let index = supply_index(&env, asset);
        let mut burn = amount * INDEX_SCALE / index;
        if burn > supply_shares(&env, &user, asset) {
            burn = supply_shares(&env, &user, asset);
        }
        let shares = supply_shares(&env, &user, asset);
        env.storage()
            .persistent()
            .set(&DataKey::Supply(user.clone(), asset), &(shares - burn));
        let tk = total_key(asset);
        let total = get_i128(&env, &tk);
        set_i128(&env, &tk, (total - amount).max(0));
        token::Client::new(&env, &token_addr).transfer(
            &env.current_contract_address(),
            &user,
            &amount,
        );
        Ok(balance - amount)
    }

    /// Enable or disable a supplied asset as collateral.
    pub fn set_collateral(
        env: Env,
        user: Address,
        asset: Asset,
        enabled: bool,
    ) -> Result<(), Error> {
        user.require_auth();
        accrue(&env)?;
        if !enabled && debt_of(&env, &user) > 0 {
            let price = read_price(&env)?;
            let real = compute_account(&env, &user, price.xlm_price, None, None);
            let health = if real.debt == 0 {
                i128::MAX
            } else {
                let mut weighted = 0i128;
                if asset != Asset::Xlm && real.xlm_collateral {
                    weighted += real.xlm_supplied * price.xlm_price / PRICE_SCALE
                        * XLM_LIQ_THRESHOLD_BPS
                        / BPS;
                }
                if asset != Asset::Usdc && real.usdc_collateral {
                    weighted += real.usdc_supplied * USDC_PRICE / PRICE_SCALE
                        * USDC_LIQ_THRESHOLD_BPS
                        / BPS;
                }
                weighted * INDEX_SCALE / real.debt
            };
            if health < INDEX_SCALE {
                return Err(Error::InsufficientCollateral);
            }
        }
        env.storage()
            .persistent()
            .set(&DataKey::Collateral(user, asset), &enabled);
        Ok(())
    }

    /// Borrow USDC against enabled collateral. Uses the LedgerVM price.
    pub fn borrow(env: Env, user: Address, amount: i128) -> Result<(), Error> {
        user.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        accrue(&env)?;
        let price = read_price(&env)?;
        let acc = compute_account(&env, &user, price.xlm_price, None, None);
        if amount > acc.borrow_power {
            return Err(Error::InsufficientCollateral);
        }
        let cfg = config(&env)?;
        let usdc = token::Client::new(&env, &cfg.usdc);
        let available = usdc.balance(&env.current_contract_address());
        if available < amount {
            return Err(Error::InsufficientLiquidity);
        }
        let index = borrow_index(&env);
        let shares = amount * INDEX_SCALE / index;
        let prev = debt_shares(&env, &user);
        env.storage()
            .persistent()
            .set(&DataKey::Borrow(user.clone()), &(prev + shares.max(1)));
        set_i128(&env, &DataKey::TotalDebt, get_i128(&env, &DataKey::TotalDebt) + amount);
        usdc.transfer(&env.current_contract_address(), &user, &amount);
        Ok(())
    }

    /// Repay USDC debt. Charges at most the outstanding debt.
    pub fn repay(env: Env, user: Address, amount: i128) -> Result<i128, Error> {
        user.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        accrue(&env)?;
        let debt = debt_of(&env, &user);
        if debt <= 0 {
            return Err(Error::NoDebt);
        }
        let pay = amount.min(debt);
        let cfg = config(&env)?;
        let usdc = token::Client::new(&env, &cfg.usdc);
        usdc.transfer(&user, &env.current_contract_address(), &pay);
        let index = borrow_index(&env);
        let shares = debt_shares(&env, &user);
        let burn = if pay == debt {
            shares
        } else {
            (pay * INDEX_SCALE / index).max(1).min(shares)
        };
        env.storage()
            .persistent()
            .set(&DataKey::Borrow(user.clone()), &(shares - burn));
        let total = get_i128(&env, &DataKey::TotalDebt);
        set_i128(&env, &DataKey::TotalDebt, (total - pay).max(0));
        Ok(pay)
    }

    /// Liquidate an unhealthy account (health factor < 1). The liquidator
    /// repays USDC debt and receives enabled collateral worth the repaid value
    /// plus a 5% bonus, taken from XLM collateral first, then USDC collateral.
    /// The repayment is capped at what the enabled collateral can cover.
    pub fn liquidate(
        env: Env,
        liquidator: Address,
        user: Address,
        repay_amount: i128,
    ) -> Result<i128, Error> {
        liquidator.require_auth();
        if repay_amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if liquidator == user {
            return Err(Error::SelfLiquidation);
        }
        accrue(&env)?;
        let price = read_price(&env)?;
        let acc = compute_account(&env, &user, price.xlm_price, None, None);
        if acc.debt == 0 {
            return Err(Error::NoDebt);
        }
        if acc.health >= INDEX_SCALE {
            return Err(Error::HealthyAccount);
        }
        // Cap the repayment at what the enabled collateral can cover plus the
        // liquidation bonus. Without this cap a liquidator could repay the
        // full debt on a deeply underwater account and receive collateral worth
        // far less than they paid.
        let max_bonus = if liq_bonus_bps(Asset::Xlm) > liq_bonus_bps(Asset::Usdc) {
            liq_bonus_bps(Asset::Xlm)
        } else {
            liq_bonus_bps(Asset::Usdc)
        };
        let max_repay = acc.collateral_value * BPS / (BPS + max_bonus);
        if max_repay <= 0 {
            return Err(Error::InsufficientCollateral);
        }
        let pay = repay_amount.min(acc.debt).min(max_repay);
        let cfg = config(&env)?;
        let usdc = token::Client::new(&env, &cfg.usdc);
        usdc.transfer(&liquidator, &env.current_contract_address(), &pay);

        // Burn debt shares for the repayment.
        let index = borrow_index(&env);
        let shares = debt_shares(&env, &user);
        let burn = if pay == acc.debt {
            shares
        } else {
            (pay * INDEX_SCALE / index).max(1).min(shares)
        };
        env.storage()
            .persistent()
            .set(&DataKey::Borrow(user.clone()), &(shares - burn));
        let total = get_i128(&env, &DataKey::TotalDebt);
        set_i128(&env, &DataKey::TotalDebt, (total - pay).max(0));

        // Seize collateral: value to seize = pay value + bonus (USD 7 decimals).
        // Only enabled collateral can be seized.
        let mut remaining_value = pay; // USDC valued at $1
        // XLM first.
        if acc.xlm_collateral {
            let xlm_bal = supply_balance(&env, &user, Asset::Xlm);
            if xlm_bal > 0 {
                let want_value = remaining_value + remaining_value * liq_bonus_bps(Asset::Xlm) / BPS;
                let mut seize_xlm = want_value * PRICE_SCALE / price.xlm_price;
                if seize_xlm > xlm_bal {
                    seize_xlm = xlm_bal;
                }
                if seize_xlm > 0 {
                    let xlm_shares = seize_xlm * INDEX_SCALE / supply_index(&env, Asset::Xlm);
                    let u_shares = supply_shares(&env, &user, Asset::Xlm);
                    let l_shares = supply_shares(&env, &liquidator, Asset::Xlm);
                    env.storage().persistent().set(
                        &DataKey::Supply(user.clone(), Asset::Xlm),
                        &(u_shares - xlm_shares),
                    );
                    env.storage().persistent().set(
                        &DataKey::Supply(liquidator.clone(), Asset::Xlm),
                        &(l_shares + xlm_shares),
                    );
                    remaining_value -= (value_usd(seize_xlm, price.xlm_price)
                        * BPS
                        / (BPS + liq_bonus_bps(Asset::Xlm)))
                        .min(remaining_value);
                }
            }
        }
        // Then USDC collateral, if any remains to cover.
        if acc.usdc_collateral && remaining_value > 0 {
            let usdc_bal = supply_balance(&env, &user, Asset::Usdc);
            if usdc_bal > 0 {
                let want_value = remaining_value + remaining_value * liq_bonus_bps(Asset::Usdc) / BPS;
                let seize_usdc = want_value.min(usdc_bal);
                if seize_usdc > 0 {
                    let si = supply_index(&env, Asset::Usdc);
                    let mut seize_shares = seize_usdc * INDEX_SCALE / si;
                    let u_shares = supply_shares(&env, &user, Asset::Usdc);
                    if seize_shares > u_shares {
                        seize_shares = u_shares;
                    }
                    let l_shares = supply_shares(&env, &liquidator, Asset::Usdc);
                    env.storage().persistent().set(
                        &DataKey::Supply(user.clone(), Asset::Usdc),
                        &(u_shares - seize_shares),
                    );
                    env.storage().persistent().set(
                        &DataKey::Supply(liquidator.clone(), Asset::Usdc),
                        &(l_shares + seize_shares),
                    );
                }
            }
        }
        Ok(pay)
    }

    // ── Views ───────────────────────────────────────────────────────────────

    pub fn reserves(env: Env) -> Result<Vec<Reserve>, Error> {
        accrue(&env)?;
        let cfg = config(&env)?;
        let util = util_bps(&env);
        let borrow_apr = borrow_apr_bps_at(util) as u32;
        let supply_apr = supply_apr_bps_at(util) as u32;
        let xlm = Reserve {
            asset: Asset::Xlm,
            symbol: String::from_str(&env, "XLM"),
            token: cfg.xlm.clone(),
            total_supplied: get_i128(&env, &DataKey::TotalXlm),
            total_borrowed: 0,
            supply_apr_bps: 0,
            borrow_apr_bps: 0,
            ltv_bps: XLM_LTV_BPS as u32,
            liq_threshold_bps: XLM_LIQ_THRESHOLD_BPS as u32,
            liq_bonus_bps: XLM_LIQ_BONUS_BPS as u32,
            collateral_only: true,
        };
        let usdc = Reserve {
            asset: Asset::Usdc,
            symbol: String::from_str(&env, "USDC"),
            token: cfg.usdc,
            total_supplied: get_i128(&env, &DataKey::TotalUsdc),
            total_borrowed: get_i128(&env, &DataKey::TotalDebt),
            supply_apr_bps: supply_apr,
            borrow_apr_bps: borrow_apr,
            ltv_bps: USDC_LTV_BPS as u32,
            liq_threshold_bps: USDC_LIQ_THRESHOLD_BPS as u32,
            liq_bonus_bps: USDC_LIQ_BONUS_BPS as u32,
            collateral_only: false,
        };
        Ok(vec![&env, xlm, usdc])
    }

    pub fn account(env: Env, user: Address) -> Result<Account, Error> {
        accrue(&env)?;
        let price = read_price(&env)?;
        Ok(compute_account(&env, &user, price.xlm_price, None, None))
    }

    pub fn health(env: Env, user: Address) -> Result<i128, Error> {
        accrue(&env)?;
        let price = read_price(&env)?;
        Ok(compute_account(&env, &user, price.xlm_price, None, None).health)
    }

    pub fn debt_of(env: Env, user: Address) -> Result<i128, Error> {
        accrue(&env)?;
        Ok(debt_of(&env, &user))
    }

    pub fn supplied_balance(env: Env, user: Address, asset: Asset) -> Result<i128, Error> {
        accrue(&env)?;
        Ok(supply_balance(&env, &user, asset))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};
    use soroban_sdk::{contract, contractimpl};

    #[contracterror]
    #[derive(Copy, Clone, Debug, Eq, PartialEq)]
    #[repr(u32)]
    enum MockError {
        Stale = 1,
    }

    #[contract]
    struct MockOracle;

    #[contractimpl]
    impl MockOracle {
        pub fn set(env: Env, twap: i128, vwap: i128, start_ms: u64, end_ms: u64) {
            let p = LedgerVmPrice {
                twap,
                vwap,
                start_ms,
                end_ms,
                start_ledger: 100,
                end_ledger: 110,
                trade_count: 12,
                base_volume: 1000,
                quote_volume: 1500,
                checkpoint_id: BytesN::from_array(&env, &[1u8; 32]),
                journal_digest: BytesN::from_array(&env, &[2u8; 32]),
                accepted_at: 111,
            };
            env.storage().instance().set(&Symbol::new(&env, "price"), &p);
        }

        pub fn fresh_price(env: Env) -> Result<LedgerVmPrice, MockError> {
            env.storage()
                .instance()
                .get(&Symbol::new(&env, "price"))
                .ok_or(MockError::Stale)
        }
    }

    const ONE_XLM: i128 = 10_000_000; // 7 decimals
    const ONE_USDC: i128 = 10_000_000;

    fn xlm_price(v: &str) -> i128 {
        // Convert "1.50" to a 14-decimal price.
        let mut parts = v.split('.');
        let whole: i128 = parts.next().unwrap().parse().unwrap();
        let frac = parts.next().unwrap_or("0");
        let mut frac_val: i128 = frac.parse::<i128>().unwrap_or(0);
        let mut digits = frac.len();
        while digits < 14 {
            frac_val *= 10;
            digits += 1;
        }
        whole * 100_000_000_000_000 + frac_val
    }

    struct Fixture<'a> {
        env: Env,
        pool: LendingPoolClient<'a>,
        oracle: MockOracleClient<'a>,
        xlm: Address,
        usdc: Address,
        user: Address,
        lp: Address,
    }

    fn setup<'a>() -> Fixture<'a> {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let lp = Address::generate(&env);

        let oracle_id = env.register(MockOracle, ());
        let oracle = MockOracleClient::new(&env, &oracle_id);
        let p = xlm_price("1.50");
        oracle.set(&p, &p, &999_000_000, &999_030_000);

        // Stellar Asset Contracts for XLM and USDC (both 7 decimals).
        let xlm_sac = env.register_stellar_asset_contract_v2(admin.clone());
        let usdc_sac = env.register_stellar_asset_contract_v2(admin.clone());
        let xlm = xlm_sac.address();
        let usdc = usdc_sac.address();

        let pool_id = env.register(LendingPool, (admin, oracle_id, xlm.clone(), usdc.clone()));
        let pool = LendingPoolClient::new(&env, &pool_id);

        // Give user and liquidator balances.
        token::StellarAssetClient::new(&env, &xlm).mint(&user, &(2_000 * ONE_XLM));
        token::StellarAssetClient::new(&env, &usdc).mint(&user, &(5_000 * ONE_USDC));
        token::StellarAssetClient::new(&env, &usdc).mint(&lp, &(5_000 * ONE_USDC));
        // LP supplies USDC so borrowing has liquidity.
        pool.supply(&lp, &Asset::Usdc, &(3_000 * ONE_USDC));

        Fixture { env, pool, oracle, xlm, usdc, user, lp }
    }

    #[test]
    fn reads_ledgervm_price() {
        let f = setup();
        let p = f.pool.price();
        assert_eq!(p.xlm_price, xlm_price("1.50"));
        assert_eq!(p.oracle, f.oracle.address);
        assert_eq!(p.start_ledger, 100);
        assert_eq!(p.journal_digest, BytesN::from_array(&f.env, &[2u8; 32]));
    }

    #[test]
    fn supply_collateral_borrow_repay_withdraw() {
        let f = setup();
        let user = &f.user;
        // Supply 1000 XLM as collateral.
        f.pool.supply(user, &Asset::Xlm, &(1_000 * ONE_XLM));
        assert_eq!(f.pool.supplied_balance(user, &Asset::Xlm), 1_000 * ONE_XLM);
        // Not collateral yet: borrow power is 0.
        let acc = f.pool.account(user);
        assert_eq!(acc.borrow_power, 0);
        assert_eq!(acc.health, i128::MAX);

        f.pool.set_collateral(user, &Asset::Xlm, &true);
        let acc = f.pool.account(user);
        // 1000 XLM * $1.50 = $1500; 65% LTV = $975.
        assert_eq!(acc.collateral_value, 1_500 * ONE_USDC);
        assert_eq!(acc.borrow_power, 975 * ONE_USDC);

        // Borrow 500 USDC works; 1000 fails (over LTV).
        assert!(f.pool.try_borrow(user, &(1_000 * ONE_USDC)).is_err());
        f.pool.borrow(user, &(500 * ONE_USDC));
        assert_eq!(f.pool.debt_of(user), 500 * ONE_USDC);
        assert_eq!(token::Client::new(&f.env, &f.usdc).balance(user), 5_500 * ONE_USDC);
        // Health = 1500 * 75% / 500 = 2.25
        let h = f.pool.health(user);
        assert_eq!(h, 2_250_000_000_000_000_000);

        // Withdrawing collateral that breaks health fails.
        assert!(f.pool.try_withdraw(user, &Asset::Xlm, &(900 * ONE_XLM)).is_err());
        // Repay part.
        f.pool.repay(user, &(500 * ONE_USDC));
        assert_eq!(f.pool.debt_of(user), 0);
        assert_eq!(f.pool.health(user), i128::MAX);
        // Now withdraw everything.
        f.pool.withdraw(user, &Asset::Xlm, &(1_000 * ONE_XLM));
        assert_eq!(f.pool.supplied_balance(user, &Asset::Xlm), 0);
        assert_eq!(
            token::Client::new(&f.env, &f.xlm).balance(user),
            2_000 * ONE_XLM
        );
    }

    #[test]
    fn interest_accrues_to_borrowers_and_usdc_suppliers() {
        let f = setup();
        // User supplies 1000 XLM collateral and borrows 750 USDC (near max 975).
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.borrow(&f.user, &(750 * ONE_USDC));
        let lp_before = f.pool.supplied_balance(&f.lp, &Asset::Usdc);

        // One year passes.
        f.env.ledger().set_timestamp(1_000_000 + 31_536_000);
        let debt_after = f.pool.debt_of(&f.user);
        let lp_after = f.pool.supplied_balance(&f.lp, &Asset::Usdc);
        // Borrow APR at the start: util = 750/3000 = 25% → 2% + 5% = 7%.
        assert!(debt_after > 750 * ONE_USDC);
        assert_eq!(debt_after, 750 * ONE_USDC * 10_700 / 10_000);
        assert!(lp_after > lp_before);
        // After accrual: util = 802.5/3052.5 = 26.29%, borrow APR = 2% + 5.25%.
        let reserves = f.pool.reserves();
        assert_eq!(reserves.get(1).unwrap().borrow_apr_bps, 725);
        assert_eq!(reserves.get(1).unwrap().supply_apr_bps, 725 * 2629 / 10_000);
    }

    #[test]
    fn liquidation_when_price_drops() {
        let f = setup();
        let user = &f.user;
        f.pool.supply(user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(user, &Asset::Xlm, &true);
        f.pool.borrow(user, &(900 * ONE_USDC));
        assert!(f.pool.health(user) >= INDEX_SCALE);
        // Healthy: liquidation refused.
        assert!(f.pool.try_liquidate(&f.lp, user, &(100 * ONE_USDC)).is_err());

        // LedgerVM reports a price drop to $1.00: collateral $1000, weighted $750 < $900 debt → HF 0.833.
        let drop = xlm_price("1.00");
        f.oracle.set(&drop, &drop, &1_000_000_000, &1_000_030_000);
        assert!(f.pool.health(user) < INDEX_SCALE);
        // Borrowing is blocked while unhealthy.
        assert!(f.pool.try_borrow(user, &ONE_USDC).is_err());

        let lp_xlm_before = f.pool.supplied_balance(&f.lp, &Asset::Xlm);
        let lp_usdc_before = token::Client::new(&f.env, &f.usdc).balance(&f.lp);
        f.pool.liquidate(&f.lp, user, &(500 * ONE_USDC));
        assert_eq!(f.pool.debt_of(user), 400 * ONE_USDC);
        // Liquidator paid 500 USDC and received 525 USD of XLM = 525 XLM at $1.
        assert_eq!(
            token::Client::new(&f.env, &f.usdc).balance(&f.lp),
            lp_usdc_before - 500 * ONE_USDC
        );
        assert_eq!(lp_xlm_before, 0);
        assert_eq!(
            f.pool.supplied_balance(&f.lp, &Asset::Xlm),
            525 * ONE_XLM
        );
        // With 400 debt and 475 XLM left ($475 * 75% = $356) still unhealthy allowed to liquidate rest.
        f.pool.liquidate(&f.lp, user, &(400 * ONE_USDC));
        assert_eq!(f.pool.debt_of(user), 0);
    }

    #[test]
    fn missing_price_blocks_borrow_and_account_views() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(100 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        // Fresh oracle instance with no price set.
        let empty_oracle_id = f.env.register(MockOracle, ());
        f.pool.set_oracle(&empty_oracle_id);
        assert!(f.pool.try_borrow(&f.user, &ONE_USDC).is_err());
        assert!(f.pool.try_account(&f.user).is_err());
    }

    #[test]
    fn borrow_fails_when_pool_lacks_liquidity() {
        let f = setup();
        token::StellarAssetClient::new(&f.env, &f.xlm).mint(&f.user, &(10_000 * ONE_XLM));
        f.pool.supply(&f.user, &Asset::Xlm, &(10_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        // Borrow power is $9,750, but the pool only holds 3,000 USDC.
        assert!(f.pool.try_borrow(&f.user, &(3_001 * ONE_USDC)).is_err());
        f.pool.borrow(&f.user, &(3_000 * ONE_USDC));
        assert_eq!(f.pool.debt_of(&f.user), 3_000 * ONE_USDC);
        // The pool is empty now; no further borrow is possible.
        assert!(f.pool.try_borrow(&f.user, &ONE_USDC).is_err());
    }

    #[test]
    fn stale_oracle_blocks_borrow_but_repay_and_withdraw_still_work() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.borrow(&f.user, &(500 * ONE_USDC));

        let empty_oracle = f.env.register(MockOracle, ());
        f.pool.set_oracle(&empty_oracle);
        assert!(f.pool.try_borrow(&f.user, &ONE_USDC).is_err());
        assert!(f.pool.try_account(&f.user).is_err());

        // Repaying does not need the oracle.
        assert_eq!(f.pool.repay(&f.user, &(500 * ONE_USDC)), 500 * ONE_USDC);
        assert_eq!(f.pool.debt_of(&f.user), 0);
        // With no debt left, withdrawing does not need the oracle either.
        f.pool.withdraw(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        assert_eq!(f.pool.supplied_balance(&f.user, &Asset::Xlm), 0);
    }

    #[test]
    fn stale_oracle_blocks_liquidation() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.borrow(&f.user, &(900 * ONE_USDC));

        let drop = xlm_price("1.00");
        f.oracle.set(&drop, &drop, &1_000_000_000, &1_000_030_000);
        assert!(f.pool.health(&f.user) < INDEX_SCALE);

        let empty_oracle = f.env.register(MockOracle, ());
        f.pool.set_oracle(&empty_oracle);
        assert!(f.pool.try_liquidate(&f.lp, &f.user, &(100 * ONE_USDC)).is_err());

        // Restore the live oracle: the liquidation goes through.
        let live = f.oracle.address.clone();
        f.pool.set_oracle(&live);
        assert_eq!(f.pool.liquidate(&f.lp, &f.user, &(100 * ONE_USDC)), 100 * ONE_USDC);
    }

    #[test]
    fn twap_vwap_deviation_above_threshold_is_rejected() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);

        // 11% deviation: diff * 10_000 > vwap * 1_000.
        f.oracle.set(
            &xlm_price("1.11"),
            &xlm_price("1.00"),
            &1_001_000_000,
            &1_001_030_000,
        );
        assert!(f.pool.try_price().is_err());
        assert!(f.pool.try_borrow(&f.user, &ONE_USDC).is_err());
        assert!(f.pool.try_account(&f.user).is_err());

        // Exactly 10% sits on the boundary and is accepted.
        f.oracle.set(
            &xlm_price("1.10"),
            &xlm_price("1.00"),
            &1_001_000_000,
            &1_001_030_000,
        );
        let p = f.pool.price();
        assert_eq!(p.xlm_price, xlm_price("1.10"));
        assert_eq!(p.xlm_vwap, xlm_price("1.00"));
    }

    #[test]
    fn rejects_zero_negative_and_over_balance_amounts() {
        let f = setup();
        assert!(f.pool.try_supply(&f.user, &Asset::Xlm, &0).is_err());
        assert!(f.pool.try_supply(&f.user, &Asset::Xlm, &-5).is_err());

        f.pool.supply(&f.user, &Asset::Xlm, &(100 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        assert!(f.pool.try_withdraw(&f.user, &Asset::Xlm, &0).is_err());
        assert!(f.pool.try_withdraw(&f.user, &Asset::Xlm, &-1).is_err());
        assert!(f.pool.try_withdraw(&f.user, &Asset::Xlm, &(101 * ONE_XLM)).is_err());
        assert!(f.pool.try_borrow(&f.user, &0).is_err());
        assert!(f.pool.try_borrow(&f.user, &-1).is_err());
        assert!(f.pool.try_repay(&f.user, &0).is_err());
        assert!(f.pool.try_repay(&f.user, &-1).is_err());
        assert!(f.pool.try_repay(&f.user, &ONE_USDC).is_err()); // NoDebt
        assert!(f.pool.try_liquidate(&f.lp, &f.user, &0).is_err());
        assert!(f.pool.try_liquidate(&f.lp, &f.user, &-1).is_err());
    }

    #[test]
    fn handles_smallest_units_and_exact_borrow_limit() {
        let f = setup();
        // 100 units of USDC (0.0000100 USDC) at $1; 80% LTV = 80 units.
        f.pool.supply(&f.user, &Asset::Usdc, &100);
        f.pool.set_collateral(&f.user, &Asset::Usdc, &true);
        let acc = f.pool.account(&f.user);
        assert_eq!(acc.collateral_value, 100);
        assert_eq!(acc.borrow_power, 80);
        assert!(f.pool.try_borrow(&f.user, &81).is_err());
        f.pool.borrow(&f.user, &80);
        assert_eq!(f.pool.debt_of(&f.user), 80);
        assert_eq!(f.pool.repay(&f.user, &40), 40);
        assert_eq!(f.pool.debt_of(&f.user), 40);
        // One base unit can be supplied and tracked exactly.
        f.pool.supply(&f.user, &Asset::Xlm, &1);
        assert_eq!(f.pool.supplied_balance(&f.user, &Asset::Xlm), 1);
    }

    #[test]
    fn liquidation_seizes_xlm_then_usdc_with_bonus() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.supply(&f.user, &Asset::Usdc, &(1_000 * ONE_USDC));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.set_collateral(&f.user, &Asset::Usdc, &true);
        f.pool.borrow(&f.user, &(1_700 * ONE_USDC));

        // XLM at $0.50: XLM weighted $375 + USDC weighted $850 = $1,225 < $1,700 debt.
        let drop = xlm_price("0.50");
        f.oracle.set(&drop, &drop, &1_000_000_000, &1_000_030_000);
        assert!(f.pool.health(&f.user) < INDEX_SCALE);

        let lp_usdc_before = f.pool.supplied_balance(&f.lp, &Asset::Usdc);
        assert_eq!(f.pool.liquidate(&f.lp, &f.user, &(1_000 * ONE_USDC)), 1_000 * ONE_USDC);

        // XLM is seized first and fully: 1000 XLM worth $500.
        assert_eq!(f.pool.supplied_balance(&f.user, &Asset::Xlm), 0);
        assert_eq!(f.pool.supplied_balance(&f.lp, &Asset::Xlm), 1_000 * ONE_XLM);
        // The remaining repay value ($523.81) plus 5% bonus = $550 is taken in USDC.
        // Total seized value = $500 + $550 = $1,050 = 1.05 x the $1,000 repaid.
        assert_eq!(
            f.pool.supplied_balance(&f.lp, &Asset::Usdc),
            lp_usdc_before + 550 * ONE_USDC
        );
        assert_eq!(f.pool.supplied_balance(&f.user, &Asset::Usdc), 450 * ONE_USDC);
        assert_eq!(f.pool.debt_of(&f.user), 700 * ONE_USDC);
    }

    #[test]
    fn liquidation_caps_repayment_when_collateral_cannot_cover_debt_and_bonus() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.borrow(&f.user, &(900 * ONE_USDC));

        // XLM crashes to $0.10: $100 of collateral against $900 of debt.
        let drop = xlm_price("0.10");
        f.oracle.set(&drop, &drop, &1_000_000_000, &1_000_030_000);
        assert!(f.pool.health(&f.user) < INDEX_SCALE);

        let lp_usdc_before = token::Client::new(&f.env, &f.usdc).balance(&f.lp);
        // Asking to repay the full 900 USDC is capped to what the collateral covers: $100 / 1.05.
        let paid = f.pool.liquidate(&f.lp, &f.user, &(900 * ONE_USDC));
        assert_eq!(paid, 100 * ONE_USDC * BPS / (BPS + XLM_LIQ_BONUS_BPS));
        assert_eq!(
            token::Client::new(&f.env, &f.usdc).balance(&f.lp),
            lp_usdc_before - paid
        );
        // The liquidator receives almost all 1000 XLM (worth $100) for ~$95.24.
        let seized = f.pool.supplied_balance(&f.lp, &Asset::Xlm);
        assert!(seized >= 999 * ONE_XLM && seized <= 1_000 * ONE_XLM);
        assert!(f.pool.supplied_balance(&f.user, &Asset::Xlm) <= 100);
        // The rest of the debt stays open and the account stays unhealthy.
        assert_eq!(f.pool.debt_of(&f.user), 900 * ONE_USDC - paid);
        assert!(f.pool.health(&f.user) < INDEX_SCALE);
    }

    #[test]
    fn liquidation_does_not_seize_non_collateral_supply() {
        let f = setup();
        // Lower total USDC supply so a year of interest makes the loan unhealthy.
        f.pool.withdraw(&f.lp, &Asset::Usdc, &(2_500 * ONE_USDC));
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM)); // NOT enabled as collateral
        f.pool.supply(&f.user, &Asset::Usdc, &(1_000 * ONE_USDC));
        f.pool.set_collateral(&f.user, &Asset::Usdc, &true);
        f.pool.borrow(&f.user, &(800 * ONE_USDC));

        // Two years of interest push debt above the 85% USDC liquidation threshold.
        f.env.ledger().set_timestamp(1_000_000 + 2 * 31_536_000);
        assert!(f.pool.health(&f.user) < INDEX_SCALE);

        let user_usdc_before = f.pool.supplied_balance(&f.user, &Asset::Usdc);
        let lp_usdc_before = f.pool.supplied_balance(&f.lp, &Asset::Usdc);
        f.pool.liquidate(&f.lp, &f.user, &(100 * ONE_USDC));

        // Only enabled USDC collateral is seized; the XLM supply is untouched.
        assert_eq!(f.pool.supplied_balance(&f.user, &Asset::Xlm), 1_000 * ONE_XLM);
        assert_eq!(f.pool.supplied_balance(&f.lp, &Asset::Xlm), 0);
        // Share conversion can lose at most a couple of base units to rounding.
        let user_after = f.pool.supplied_balance(&f.user, &Asset::Usdc);
        let lp_after = f.pool.supplied_balance(&f.lp, &Asset::Usdc);
        let expect_user = user_usdc_before - 105 * ONE_USDC;
        let expect_lp = lp_usdc_before + 105 * ONE_USDC;
        assert!((user_after - expect_user).abs() <= 2);
        assert!((lp_after - expect_lp).abs() <= 2);
    }

    #[test]
    fn user_actions_require_authorization_and_self_liquidation_fails() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(1_000 * ONE_XLM));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.borrow(&f.user, &(500 * ONE_USDC));

        // No mocked auth: every user action must fail.
        f.env.mock_auths(&[]);
        assert!(f.pool.try_supply(&f.user, &Asset::Xlm, &ONE_XLM).is_err());
        assert!(f.pool.try_withdraw(&f.user, &Asset::Xlm, &ONE_XLM).is_err());
        assert!(f.pool.try_borrow(&f.user, &ONE_USDC).is_err());
        assert!(f.pool.try_repay(&f.user, &ONE_USDC).is_err());
        assert!(f.pool.try_set_collateral(&f.user, &Asset::Xlm, &false).is_err());
        f.env.mock_all_auths();

        // An unhealthy user cannot liquidate their own account.
        let drop = xlm_price("0.50");
        f.oracle.set(&drop, &drop, &1_000_030_000, &1_000_060_000);
        assert!(f.pool.health(&f.user) < INDEX_SCALE);
        assert!(f.pool.try_liquidate(&f.user, &f.user, &ONE_USDC).is_err());
    }

    #[test]
    fn toggle_collateral_respects_health() {
        let f = setup();
        f.pool.supply(&f.user, &Asset::Xlm, &(100 * ONE_XLM));
        f.pool.supply(&f.user, &Asset::Usdc, &(100 * ONE_USDC));
        f.pool.set_collateral(&f.user, &Asset::Xlm, &true);
        f.pool.set_collateral(&f.user, &Asset::Usdc, &true);
        // Collateral $150 + $100 = $250; max borrow = 150*65% + 100*80% = $177.50
        f.pool.borrow(&f.user, &(150 * ONE_USDC));
        // Turning XLM off leaves $100*85% = $85 weighted < $150 debt → refused.
        assert!(f.pool.try_set_collateral(&f.user, &Asset::Xlm, &false).is_err());
        f.pool.repay(&f.user, &(70 * ONE_USDC));
        // Debt $80, USDC collateral weighted $85 → health >= 1, disabling XLM allowed.
        f.pool.set_collateral(&f.user, &Asset::Xlm, &false);
        let acc = f.pool.account(&f.user);
        assert!(!acc.xlm_collateral);
        assert!(acc.usdc_collateral);
    }

    #[test]
    fn only_admin_changes_oracle() {
        let f = setup();
        let empty = f.env.register(MockOracle, ());
        // With no mocked auths, set_oracle must fail: it needs the admin's auth.
        f.env.mock_auths(&[]);
        assert!(f.pool.try_set_oracle(&empty).is_err());
        // The admin can change the oracle when its auth is mocked.
        f.env.mock_all_auths();
        f.pool.set_oracle(&empty);
        assert_eq!(f.pool.config().oracle, empty);
    }
}
