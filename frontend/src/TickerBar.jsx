import { Link } from "react-router-dom";
import { fmtNum, shortHash } from "./format.js";
import AssetIcon from "./AssetIcon.jsx";

// Bottom strip: LedgerVM-verified XLM price (USDC shown at its $1 peg) and market snapshot.
function TickerBar({ markets }) {
  const price = markets?.price;
  const totals = markets?.totals;
  const items = (
    <>
      <Link className="tbar-item" to="/lend" style={{ textDecoration: "none", color: "inherit" }}>
        <AssetIcon sym="XLM" size={20} />
        <span className="tbar-sym">XLM/USDC</span>
        <span className="tbar-px up">{price ? `$${fmtNum(price.price, 5)}` : "—"}</span>
        {price && (
          <span className="tbar-chg up" title="Verified by LedgerVM (proof-backed TWAP)">
            ✓ LedgerVM {shortHash(price.journalDigest)}
          </span>
        )}
      </Link>
      <Link className="tbar-item" to="/lend" style={{ textDecoration: "none", color: "inherit" }}>
        <AssetIcon sym="USDC" size={20} />
        <span className="tbar-sym">USDC</span>
        <span className="tbar-px">$1.00</span>
        <span className="tbar-chg">$1 peg</span>
      </Link>
      <Link className="tbar-item" to="/lend" style={{ textDecoration: "none", color: "inherit" }}>
        <span className="tbar-sym">Market</span>
        <span className="tbar-px">{totals ? `$${fmtNum(totals.totalMarketUsd, 0)}` : "—"}</span>
      </Link>
      <Link className="tbar-item" to="/lend" style={{ textDecoration: "none", color: "inherit" }}>
        <span className="tbar-sym">Borrowed</span>
        <span className="tbar-px">{totals ? `$${fmtNum(totals.borrowedUsd, 0)}` : "—"}</span>
      </Link>
      <Link className="tbar-item" to="/proofs" style={{ textDecoration: "none", color: "inherit" }}>
        <span className="tbar-sym">Proof</span>
        <span className="tbar-px">Ledgers {price ? `${price.startLedger}–${price.endLedger}` : "—"}</span>
      </Link>
    </>
  );

  return (
    <div className="tbar">
      <div className="tbar-track">
        <div className="tbar-group">{items}</div>
        <div className="tbar-group" aria-hidden="true">{items}</div>
      </div>
    </div>
  );
}

export default TickerBar;
