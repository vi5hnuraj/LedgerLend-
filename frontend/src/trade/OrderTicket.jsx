import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { getQuote } from "../api.js";
import AssetIcon from "../AssetIcon.jsx";
import Icon from "../icons.jsx";
import { fmtPct, fmtToken, fmtUsd } from "../format.js";
import { planLeverage, leverageSteps, MAX_LEVERAGE, MIN_LEVERAGE } from "../leverage.js";
import { executeAction } from "../tx.js";
import { DrawerHead } from "./panels.jsx";

const SLIPPAGE_OPTIONS = [10, 50, 100]; // bps
const PCT_CHIPS = [25, 50, 75, 100];

// Order ticket. Orders are market orders at the best available DEX price —
// there is no limit-order book behind it.
//   spot     = a plain DEX swap
//   leverage = post XLM, borrow USDC against it at the pool's 65% LTV, buy more
//              XLM — a real position settled by the LendingPool contract
export default function OrderTicket({
  wallet, account, markets, xlmPrice, displayPrice, book,
  side, onSide, chartPrice, onClearChartPrice, onToast, onTraded, onClose,
}) {
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState(null);
  const [slippageBps, setSlippageBps] = useState(50);
  const [busy, setBusy] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [countdown, setCountdown] = useState(60);
  const [tradeType, setTradeType] = useState("spot");
  const [lev, setLev] = useState(1.5);
  const [levStep, setLevStep] = useState(null); // index of the step currently signing

  // The side can also be changed from the chart's buy/sell buttons. An amount
  // typed for one side is in the other side's currency, so it is cleared unless
  // the flip button carried the quoted amount across.
  const clearOrder = () => { setAmount(""); setQuote(null); setQuoteErr(null); };
  const [amountSide, setAmountSide] = useState(side);
  if (amountSide !== side) {
    setAmountSide(side);
    clearOrder();
  }

  /* debounced quote — spot only; a leverage ticket never takes a DEX quote
     up front because the swap is the last step of the chain. */
  useEffect(() => {
    if (tradeType === "leverage") {
      setQuote(null);
      setQuoteErr(null);
      return undefined;
    }
    let stale = false; // a slow quote must not land after the side or amount changed
    const t = setTimeout(async () => {
      if (amount && Number(amount) > 0) {
        try {
          const q = await getQuote(side, amount);
          if (stale) return;
          setQuote(q);
          setQuoteErr(null);
        } catch (e) {
          if (stale) return;
          setQuote(null);
          setQuoteErr(e.message);
        }
      } else {
        setQuote(null);
        setQuoteErr(null);
      }
    }, 300);
    return () => { stale = true; clearTimeout(t); };
  }, [side, amount, tradeType]);

  /* review-modal countdown */
  useEffect(() => {
    if (!modalOpen) { setCountdown(60); return undefined; }
    setCountdown(60);
    const id = setInterval(() => setCountdown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(id);
  }, [modalOpen]);

  /* ── derived ──────────────────────────────────────────────────────── */
  const payAsset = side === "buy" ? "USDC" : "XLM";
  const receiveAsset = side === "buy" ? "XLM" : "USDC";
  const maxPay = side === "buy"
    ? Number(account?.wallet?.USDC ?? 0)
    : Number(account?.wallet?.XLM ?? 0);

  const minReceive = quote?.receiveAmount
    ? Number(quote.receiveAmount) * (1 - slippageBps / 10000)
    : null;

  // Effective execution price in USDC per XLM vs the LedgerVM oracle price.
  const vsOracle = useMemo(() => {
    if (!quote || !(Number(quote.payAmount) > 0) || !(Number(quote.receiveAmount) > 0) || !(xlmPrice > 0)) return null;
    const eff = side === "buy"
      ? Number(quote.payAmount) / Number(quote.receiveAmount)   // USDC spent per XLM got
      : Number(quote.receiveAmount) / Number(quote.payAmount); // USDC got per XLM sold
    if (!(eff > 0)) return null;
    const diffPct = ((eff - xlmPrice) / xlmPrice) * 100;
    const worse = side === "buy" ? diffPct > 0 : diffPct < 0; // paying more / receiving less
    const mag = Math.abs(diffPct);
    const cls = worse ? (mag > 3 ? "bad" : mag > 1 ? "warn" : "good") : "good";
    const text = worse
      ? `${fmtPct(mag, 2)} worse than oracle`
      : mag < 0.01
        ? "In line with oracle"
        : `${fmtPct(mag, 2)} better than oracle`;
    return { cls, text, eff };
  }, [quote, side, xlmPrice]);

  /* ── actions ──────────────────────────────────────────────────────── */
  const retryQuote = async () => {
    try {
      const q = await getQuote(side, amount);
      setQuote(q);
      setQuoteErr(null);
    } catch (e) {
      setQuoteErr(e.message);
    }
  };

  const openModal = () => {
    if (!wallet.account) { wallet.connect?.(); return; }
    if (quoteErr) { retryQuote(); return; } // clicking again retries the quote
    if (!quote || !(Number(amount) > 0)) return;
    setModalOpen(true);
  };

  const executeTrade = async () => {
    if (countdown <= 0) { setModalOpen(false); return; }
    setBusy(true);
    try {
      const res = await executeAction({
        user: wallet.account,
        mode: wallet.mode || "freighter",
        walletId: wallet.walletId,
        action: "trade",
        side,
        amount,
        slippageBps,
      });
      if (!res.ok) throw new Error(res.error || "Trade failed");
      onToast?.({ kind: "ok", msg: `Swapped ${quote?.payAmount || amount} ${payAsset} → ${quote?.receiveAmount || "?"} ${receiveAsset} ✓` });
      setAmount("");
      setQuote(null);
      setModalOpen(false);
      onTraded();
    } catch (e) {
      onToast?.({ kind: "err", msg: e.message });
    } finally {
      setBusy(false);
    }
  };

  const setPercent = (pct) => {
    const v = (maxPay * pct) / 100;
    setAmount(String(Number(v.toFixed(pct === 100 ? 7 : 4))));
  };

  const ctaLabel = () => {
    if (!wallet.account) return "Connect Stellar Wallet";
    if (busy) return "Trading…";
    if (!(Number(amount) > 0)) return "Enter an amount";
    if (quoteErr) return "Quote unavailable — retry";
    if (!quote) return "Waiting for quote…";
    if (Number(quote.receiveAmount) <= 0) return "Not enough DEX liquidity";
    return `${side === "buy" ? "Buy" : "Sell"} XLM`;
  };

  /* ── leverage ─────────────────────────────────────────────────────── */
  const levPlan = useMemo(
    () =>
      planLeverage({
        collateralXlm: Number(amount) || 0,
        leverage: lev,
        xlmPrice,
        account,
        markets,
      }),
    [amount, lev, xlmPrice, account, markets],
  );

  const levSteps = useMemo(() => leverageSteps(levPlan, { slippageBps }), [levPlan, slippageBps]);

  const levCtaLabel = () => {
    if (!wallet.account) return "Connect Stellar Wallet";
    if (busy && levStep != null) return `${levStep + 1}/${levSteps.length} · ${levSteps[levStep]?.label || "Signing…"}`;
    if (!levPlan.ok) return levPlan.reasons[0] || "Cannot open position";
    return `Open ${levPlan.leverage.toFixed(2)}x long`;
  };

  // Open a leverage position: post collateral → borrow USDC → buy XLM.
  // Every step is its own wallet signature and its own on-chain transaction,
  // so a failure part-way leaves a state you can close from Lend (withdraw
  // the collateral, or repay the debt) rather than a stuck position.
  const executeLeverage = async () => {
    if (!wallet.account) { wallet.connect?.(); return; }
    if (!levPlan.ok) { onToast?.({ kind: "err", msg: levPlan.reasons[0] }); return; }
    setBusy(true);
    let failedAt = -1;
    try {
      for (let i = 0; i < levSteps.length; i += 1) {
        const { label, ...params } = levSteps[i];
        failedAt = i;
        setLevStep(i);
        const res = await executeAction({
          user: wallet.account,
          mode: wallet.mode || "freighter",
          walletId: wallet.walletId,
          ...params,
        });
        if (!res.ok) throw new Error(res.error || `${label} failed`);
      }
      failedAt = -1;
      onToast?.({
        kind: "ok",
        msg:
          `Opened ${levPlan.leverage.toFixed(2)}x long · ${levPlan.collateralXlm.toFixed(4)} XLM collateral · ` +
          `borrowed ${levPlan.borrowUsdc.toFixed(4)} USDC ✓`,
      });
      setAmount("");
      onTraded();
    } catch (e) {
      const where = failedAt >= 0 ? ` — failed at “${levSteps[failedAt].label}”` : "";
      onToast?.({ kind: "err", msg: `${e.message}${where}` });
    } finally {
      setBusy(false);
      setLevStep(null);
    }
  };

  const flip = () => {
    const next = side === "buy" ? "sell" : "buy";
    clearOrder();
    if (quote?.receiveAmount) setAmount(String(Number(quote.receiveAmount).toFixed(4)));
    setAmountSide(next);
    onSide(next);
  };

  const pickType = (next) => { setTradeType(next); clearOrder(); setLevStep(null); };

  const bestBid = book?.bestBid;
  const bestAsk = book?.bestAsk;

  return (
    <>
      <DrawerHead title="XLM / USDC" onClose={onClose}>
        <span className="mr-tag">{tradeType === "leverage" ? "LendingPool" : "Market order"}</span>
      </DrawerHead>
      <div className="drawer-body ticket">
        {tradeType === "spot" && (
          <div className="side-tiles">
            <button className={`sell ${side === "sell" ? "on" : ""}`} aria-pressed={side === "sell"} onClick={() => onSide("sell")}>
              <span>Sell</span><b>{bestBid != null ? fmtUsd(bestBid, 4) : "—"}</b>
            </button>
            <button className={`buy ${side === "buy" ? "on" : ""}`} aria-pressed={side === "buy"} onClick={() => onSide("buy")}>
              <span>Buy</span><b>{bestAsk != null ? fmtUsd(bestAsk, 4) : "—"}</b>
            </button>
            {bestBid != null && bestAsk != null && <em title="Spread">{(bestAsk - bestBid).toFixed(4)}</em>}
          </div>
        )}
        <div className="line-tabs">
          <button className={tradeType === "spot" ? "active" : ""} onClick={() => pickType("spot")}>Spot</button>
          <button className={tradeType === "leverage" ? "active" : ""} onClick={() => pickType("leverage")}>Leverage</button>
        </div>

        {tradeType === "leverage" && (
          <div className="lev">
            <div className="lev-input">
              <div className="tw-box-top">
                <span>Collateral</span>
                <span className="bal">
                  {fmtToken(levPlan.walletXlm, 4)} XLM
                  <span className="tw-chips">
                    <button onClick={() => setAmount(String(Number((levPlan.walletXlm * 0.5).toFixed(4))))}>50%</button>
                    <button onClick={() => setAmount(String(Number((levPlan.walletXlm * 0.9).toFixed(4))))}>90%</button>
                  </span>
                </span>
              </div>
              <div className="tw-amount">
                <input
                  type="number" min="0" step="any" placeholder="0.0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <span className="tw-sym"><AssetIcon sym="XLM" size={16} />XLM</span>
              </div>
              <div className="tw-usd">
                {Number(amount) > 0 ? `≈ ${fmtUsd(levPlan.collateralUsd, 2)}` : "Enter the XLM to post"}
              </div>
            </div>

            <div className="lev-slider">
              <div className="lev-slider-top">
                <span className="k">Leverage</span>
                <span className={`lev-risk ${levPlan.risk.key}`}>{levPlan.risk.label}</span>
              </div>
              <div className="lev-slider-row">
                <b>{levPlan.leverage.toFixed(2)}x</b>
                <input
                  type="range"
                  min={MIN_LEVERAGE}
                  max={MAX_LEVERAGE}
                  step="0.05"
                  value={lev}
                  onChange={(e) => setLev(Number(e.target.value))}
                />
                <span className="lev-max">{MAX_LEVERAGE.toFixed(2)}x max</span>
              </div>
              <div className="lev-slider-hint">
                Capped at {MAX_LEVERAGE.toFixed(2)}x — the pool lends up to 65% against XLM. Nothing is looped or re-collateralised.
              </div>
            </div>

            <div className="tw-quote lev-readout">
              <div className="tw-qrow">
                <span className="k">You post</span>
                <span className="v">{fmtToken(levPlan.collateralXlm, 4)} XLM · {fmtUsd(levPlan.collateralUsd, 2)}</span>
              </div>
              <div className="tw-qrow">
                <span className="k">Borrow from pool</span>
                <span className="v">{fmtToken(levPlan.borrowUsdc, 4)} USDC</span>
              </div>
              <div className="tw-qrow">
                <span className="k">Buy on DEX</span>
                <span className="v">≈ {fmtToken(levPlan.borrowUsdc, 4)} USDC → XLM</span>
              </div>
              <div className="tw-qrow total">
                <span className="k">XLM exposure</span>
                <span className="v">
                  {fmtToken(levPlan.collateralXlm + (levPlan.borrowUsdc / (xlmPrice || 1)), 4)} XLM · {fmtUsd(levPlan.exposureUsd, 2)}
                </span>
              </div>
              <div className="tw-qrow">
                <span className="k">Health factor after</span>
                <span className={`v ${levPlan.healthFactor == null ? "" : levPlan.healthFactor < 1.25 ? "bad" : levPlan.healthFactor < 1.6 ? "warn" : "good"}`}>
                  {levPlan.collateralXlm > 0
                    ? `${levPlan.healthFactor == null ? "—" : levPlan.healthFactor.toFixed(2)}${
                        levPlan.currentHealthFactor != null ? ` · now ${levPlan.currentHealthFactor.toFixed(2)}` : ""
                      }`
                    : "—"}
                </span>
              </div>
              <div className="tw-qrow">
                <span className="k">Liquidation price</span>
                <span className={`v ${levPlan.liqDropPct != null && levPlan.liqDropPct < 10 ? "bad" : ""}`}>
                  {levPlan.collateralXlm > 0 && levPlan.liquidationXlmPrice != null
                    ? `${fmtUsd(levPlan.liquidationXlmPrice, 4)} · ${levPlan.liqDropPct?.toFixed(1) ?? "—"}% below oracle`
                    : "—"}
                </span>
              </div>
            </div>

            {levPlan.collateralXlm > 0 && levPlan.reasons.length > 0 && (
              <div className="tw-alert err">{levPlan.reasons[0]}</div>
            )}

            {levSteps.length > 0 ? (
              <ol className="lev-steps">
                {levSteps.map((s, i) => (
                  <li key={s.label} className={busy && levStep === i ? "on" : busy && levStep > i ? "done" : ""}>
                    {s.label}
                  </li>
                ))}
              </ol>
            ) : (
              <div className="lev-steps-empty">Enter collateral to see the on-chain steps.</div>
            )}

            <button
              className={`tw-cta ${!wallet.account ? "neutral" : "lev"}`}
              disabled={busy || (!!wallet.account && !levPlan.ok)}
              onClick={executeLeverage}
            >
              {levCtaLabel()}
            </button>

            <div className="tw-note">
              Real position: collateral and debt settle in the LendingPool contract, the buy settles on the
              Stellar DEX. Borrowing costs the pool's borrow APR; if health factor falls below 1.00 the
              position is liquidated on chain. Testnet only, no real value.
            </div>
          </div>
        )}

        {tradeType === "spot" && (
        <>
        {/* price picked from the chart — reference only, market order */}
        {chartPrice != null && (
          <button
            type="button"
            className="tw-chart-price"
            title="LedgerLend executes market orders at the best available DEX price — this is a reference, not a limit order. Click to clear."
            onClick={onClearChartPrice}
          >
            <span className="k">Chart price</span>
            <b>{fmtUsd(chartPrice, 4)}</b>
            <span className="hint">reference · market order</span>
            <span className="x">✕</span>
          </button>
        )}
        {/* pay box */}
        <div className="tw-box">
          <div className="tw-box-top">
            <span>You pay</span>
            <span className="bal">
              {fmtToken(maxPay, 4)} {payAsset}
              <span className="tw-chips">
                {PCT_CHIPS.map((p) => (
                  <button key={p} onClick={() => setPercent(p)}>{p === 100 ? "MAX" : `${p}%`}</button>
                ))}
              </span>
            </span>
          </div>
          <div className="tw-amount">
            <input
              type="number" min="0" step="any" placeholder="0.0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && quote) openModal(); }}
            />
            <span className="tw-sym"><AssetIcon sym={payAsset} size={16} />{payAsset}</span>
          </div>
          <div className="tw-usd">
            {Number(amount) > 0
              ? `≈ ${fmtUsd(Number(amount) * (payAsset === "USDC" ? 1 : displayPrice), 2)}`
              : "Enter an amount"}
          </div>
        </div>

        {/* flip */}
        <div className="tw-flip-row">
          <button
            className="tw-flip"
            title="Flip direction"
            aria-label="Flip direction"
            onClick={flip}
          >⇅</button>
        </div>

        {/* receive box */}
        <div className="tw-box recv">
          <div className="tw-box-top"><span>You receive (est.)</span></div>
          <div className="tw-amount">
            <span className="fixed" style={{ color: quote && Number(quote.receiveAmount) > 0 ? "var(--up)" : "var(--faint)" }}>
              {quote ? fmtToken(quote.receiveAmount, 4) : "—"}
            </span>
            <span className="tw-sym"><AssetIcon sym={receiveAsset} size={16} />{receiveAsset}</span>
          </div>
          <div className="tw-usd">
            {quote && Number(quote.receiveAmount) > 0
              ? `≈ ${fmtUsd(Number(quote.receiveAmount) * (receiveAsset === "USDC" ? 1 : displayPrice), 2)}`
              : "Quote appears as you type"}
          </div>
        </div>

        {quoteErr && <div className="tw-alert err">{quoteErr}</div>}

        {/* quote details */}
        <div className="tw-quote">
          <div className="tw-qrow">
            <span className="k">Rate</span>
            <span className="v">{quote ? `${fmtUsd(quote.rate, 4)} ${receiveAsset}/${payAsset}` : "—"}</span>
          </div>
          <div className="tw-qrow">
            <span className="k">Execution vs oracle</span>
            <span className={`v ${vsOracle?.cls || ""}`}>
              {vsOracle ? vsOracle.text : "—"}
            </span>
          </div>
          <div className="tw-qrow">
            <span className="k">Slippage limit</span>
            <span className="v">
              <span className="tw-slippage">
                {SLIPPAGE_OPTIONS.map((b) => (
                  <button key={b} className={slippageBps === b ? "active" : ""} onClick={() => setSlippageBps(b)}>
                    {(b / 100).toFixed(1)}%
                  </button>
                ))}
              </span>
            </span>
          </div>
          <div className="tw-qrow">
            <span className="k">Minimum received</span>
            <span className="v">{minReceive != null ? `${fmtToken(minReceive, 4)} ${receiveAsset}` : "—"}</span>
          </div>
          <div className="tw-qrow">
            <span className="k">Network fee</span>
            <span className="v good">~0.00001 XLM</span>
          </div>
        </div>

        <button
          className={`tw-cta ${!wallet.account ? "neutral" : side}`}
          disabled={busy || (!!wallet.account && (!(Number(amount) > 0) || (!quote && !quoteErr)))}
          onClick={openModal}
        >
          {ctaLabel()}
        </button>

        <div className="tw-note">
          Settles on the Stellar DEX as a strict-send path payment with min-receive
          protection. Real XLM and Circle testnet USDC — testnet only, no real value.
        </div>
        </>
        )}
      </div>

      {modalOpen && quote && createPortal(
        <div className="modal-overlay" onClick={() => setModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Review trade</h3>
              <button className="icon-btn" aria-label="Close" onClick={() => setModalOpen(false)}><Icon name="close" /></button>
            </div>
            <div className="modal-swap">
              <div className="side-col">
                <div className="lbl">You pay</div>
                <div className="amt">{fmtToken(quote.payAmount, 4)} {payAsset}</div>
              </div>
              <div className="arrow">→</div>
              <div className="side-col">
                <div className="lbl">You receive</div>
                <div className="amt recv">{fmtToken(quote.receiveAmount, 4)} {receiveAsset}</div>
              </div>
            </div>
            <div className={`modal-count ${countdown <= 10 ? "expired" : ""}`}>
              <span>Quote expires in</span>
              <b>{countdown}s</b>
              {countdown <= 10 && <span>— price may have moved</span>}
            </div>
            <div className="modal-rows">
              <div className="modal-row">
                <span className="modal-k">Rate</span>
                <span className="modal-v">{fmtUsd(quote.rate, 4)} {receiveAsset} per {payAsset}</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Slippage tolerance</span>
                <span className="modal-v">{fmtPct(slippageBps / 100)}</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Minimum received</span>
                <span className="modal-v">{fmtToken(minReceive, 4)} {receiveAsset}</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Venue</span>
                <span className="modal-v">Stellar DEX (testnet)</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Settlement</span>
                <span className="modal-v mono" style={{ fontSize: 11 }}>{wallet.account ? `${wallet.account.slice(0, 8)}…${wallet.account.slice(-6)}` : "—"}</span>
              </div>
            </div>
            <div className="modal-foot">
              <button className={`tw-cta ${side}`} disabled={busy || countdown <= 0} onClick={executeTrade}>
                {busy ? "Trading…" : countdown <= 0 ? "Quote expired — go back" : `Confirm ${side === "buy" ? "Buy" : "Sell"} XLM`}
              </button>
              <div className="modal-expire">
                A Stellar path payment is submitted from your wallet. Minimum receive protects you from slippage.
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
