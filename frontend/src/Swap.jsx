import { useEffect, useMemo, useState } from "react";
import { getQuote } from "./api.js";
import { executeAction } from "./tx.js";
import { fmtUsd, fmtToken, fmtPct } from "./format.js";
import AssetIcon from "./AssetIcon.jsx";

const SLIPPAGE_OPTIONS = [10, 50, 100]; // bps
const PCT_CHIPS = [25, 50, 75, 100];
const ASSETS = ["XLM", "USDC"];

/* ── Zona-style swap workspace ─────────────────────────────────────────── */
export default function Swap({ wallet, markets, account, onToast, refresh }) {
  const [from, setFrom] = useState("XLM");
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(50);
  const [busy, setBusy] = useState(false);

  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState(null);

  const price = markets?.price;
  const xlmPrice = Number(price?.price || 0);
  const to = from === "XLM" ? "USDC" : "XLM";

  // The quote API is side-based: "sell" spends XLM, "buy" spends USDC.
  const side = from === "XLM" ? "sell" : "buy";

  const maxPay = Number(account?.wallet?.[from] ?? 0);
  const fromUsd = from === "USDC" ? 1 : xlmPrice;
  const toUsd = to === "USDC" ? 1 : xlmPrice;

  /* ── debounced quote ────────────────────────────────────────────────── */
  useEffect(() => {
    const t = setTimeout(async () => {
      if (amount && Number(amount) > 0) {
        try {
          const q = await getQuote(side, amount);
          setQuote(q);
          setQuoteErr(null);
        } catch (e) {
          setQuote(null);
          setQuoteErr(e.message);
        }
      } else {
        setQuote(null);
        setQuoteErr(null);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [side, amount]);

  /* ── derived ────────────────────────────────────────────────────────── */
  const receiveAmount = quote ? Number(quote.receiveAmount) : null;
  const minReceive = receiveAmount ? receiveAmount * (1 - slippageBps / 10000) : null;

  const vsOracle = useMemo(() => {
    if (!quote || !(Number(quote.payAmount) > 0) || !(receiveAmount > 0) || !(xlmPrice > 0)) return null;
    const eff = side === "sell"
      ? Number(quote.receiveAmount) / Number(quote.payAmount) // USDC per XLM sold
      : Number(quote.payAmount) / Number(quote.receiveAmount); // USDC per XLM bought
    if (!(eff > 0)) return null;
    const diffPct = ((eff - xlmPrice) / xlmPrice) * 100;
    const worse = side === "sell" ? diffPct < 0 : diffPct > 0;
    const mag = Math.abs(diffPct);
    const cls = worse ? (mag > 3 ? "bad" : mag > 1 ? "warn" : "good") : "good";
    const text = worse
      ? `${fmtPct(mag, 2)} worse than oracle`
      : mag < 0.01 ? "In line with oracle" : `${fmtPct(mag, 2)} better than oracle`;
    return { cls, text };
  }, [quote, side, xlmPrice, receiveAmount]);

  /* ── actions ────────────────────────────────────────────────────────── */
  const setPercent = (pct) => {
    const v = (maxPay * pct) / 100;
    setAmount(String(Number(v.toFixed(pct === 100 ? 7 : 4))));
  };

  const flip = () => {
    const carried = quote?.receiveAmount ? String(Number(quote.receiveAmount).toFixed(4)) : "";
    setFrom(to);
    setAmount(carried);
    setQuote(null);
    setQuoteErr(null);
  };

  const ctaLabel = () => {
    if (!wallet.account) return "Connect Stellar Wallet";
    if (busy) return "Swapping…";
    if (!(Number(amount) > 0)) return "Enter an amount";
    if (quoteErr) return "Quote unavailable — retry";
    if (!quote) return "Waiting for quote…";
    if (receiveAmount <= 0) return "Not enough DEX liquidity";
    if (Number(amount) > maxPay) return `Not enough ${from}`;
    return `Swap ${from} → ${to}`;
  };

  const executeSwap = async () => {
    if (!wallet.account) { wallet.connect?.(); return; }
    if (quoteErr) { setQuote(null); setAmount(""); return; }
    if (!quote || !(Number(amount) > 0) || Number(amount) > maxPay) return;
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
      if (!res.ok) throw new Error(res.error || "Swap failed");
      onToast?.({
        kind: "ok",
        msg: `Swapped ${fmtToken(quote.payAmount, 4)} ${from} → ${fmtToken(quote.receiveAmount, 4)} ${to} ✓`,
      });
      setAmount("");
      setQuote(null);
      refresh();
    } catch (e) {
      onToast?.({ kind: "err", msg: e.message });
    } finally {
      setBusy(false);
    }
  };

  /* ── render ─────────────────────────────────────────────────────────── */
  return (
    <div className="sw-page">
      <div className="sw-col">
        {/* main swap card */}
        <div className="card sw-card">
          <div className="sw-head">
            <div>
              <div className="sw-title">Swap</div>
              <div className="sw-sub">Stellar DEX path payment · testnet</div>
            </div>
          </div>

          {/* from box */}
          <div className="tw-box">
            <div className="tw-box-top">
              <span>You pay</span>
              <span className="bal">
                {fmtToken(maxPay, 4)} {from}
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
                onKeyDown={(e) => { if (e.key === "Enter" && quote) executeSwap(); }}
              />
              <span className="tw-sym pick">
                <AssetIcon sym={from} size={16} />
                {from}
                <span className="tw-sym-toggle">
                  {ASSETS.filter((s) => s !== from).map((s) => (
                    <button key={s} onClick={() => { setFrom(s); setAmount(""); setQuote(null); setQuoteErr(null); }}>{s}</button>
                  ))}
                </span>
              </span>
            </div>
            <div className="tw-usd">
              {Number(amount) > 0 ? `≈ ${fmtUsd(Number(amount) * fromUsd, 2)}` : "Enter an amount"}
            </div>
          </div>

          {/* flip */}
          <div className="tw-flip-row">
            <button className="tw-flip" title="Flip direction" onClick={flip}>⇅</button>
          </div>

          {/* to box */}
          <div className="tw-box recv">
            <div className="tw-box-top"><span>You receive (est.)</span></div>
            <div className="tw-amount">
              <span className="fixed" style={{ color: receiveAmount > 0 ? "var(--up)" : "var(--faint)" }}>
                {receiveAmount > 0 ? fmtToken(receiveAmount, 4) : "—"}
              </span>
              <span className="tw-sym pick">
                <AssetIcon sym={to} size={16} />
                {to}
              </span>
            </div>
            <div className="tw-usd">
              {receiveAmount > 0
                ? `≈ ${fmtUsd(receiveAmount * toUsd, 2)}`
                : "Quote appears as you type"}
            </div>
          </div>

          {quoteErr && <div className="tw-alert err">{quoteErr}</div>}

          {/* quote details */}
          <div className="tw-quote">
            <div className="tw-qrow">
              <span className="k">Execution vs oracle</span>
              <span className={`v ${vsOracle?.cls || ""}`}>{vsOracle ? vsOracle.text : "—"}</span>
            </div>
            <div className="tw-qrow">
              <span className="k">Minimum received</span>
              <span className="v">{minReceive ? `${fmtToken(minReceive, 4)} ${to}` : "—"}</span>
            </div>
            <div className="tw-qrow">
              <span className="k">Network fee</span>
              <span className="v good">~0.00001 XLM</span>
            </div>
          </div>

          <button
            className={`tw-cta ${!wallet.account ? "neutral" : "go"}`}
            disabled={busy || (!!wallet.account && (!(Number(amount) > 0) || (!quote && !quoteErr) || Number(amount) > maxPay))}
            onClick={executeSwap}
          >
            {ctaLabel()}
          </button>

          {/* Zona-style meta line: rate left, slippage right */}
          <div className="sw-meta">
            <span className="rate">
              {quote
                ? `${fmtUsd(quote.rate, 4)} ${to}/${from}`
                : xlmPrice > 0
                  ? `1 XLM = ${fmtUsd(xlmPrice, 4)}`
                  : "—"}
            </span>
            <div className="sw-slip">
              <span className="k">Slippage</span>
              {SLIPPAGE_OPTIONS.map((b) => (
                <button key={b} className={slippageBps === b ? "active" : ""} onClick={() => setSlippageBps(b)}>
                  {(b / 100).toFixed(1)}%
                </button>
              ))}
            </div>
          </div>

          <div className="tw-note">
            Settles on the Stellar DEX as a strict-send path payment with min-receive
            protection. Real XLM and Circle testnet USDC — testnet only, no real value.
          </div>
        </div>
      </div>
    </div>
  );
}
