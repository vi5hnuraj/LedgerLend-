import { useCallback, useEffect, useState } from "react";
import { getProofs, getProof } from "./api.js";
import { fmtNum, fmtUsd, fmtDate, shortHash } from "./format.js";

function Field({ k, v, mono = true }) {
  return (
    <div className="proof-row">
      <span className="proof-k">{k}</span>
      <span className={`proof-v ${mono ? "mono" : ""}`} style={{ wordBreak: "break-all" }}>{v}</span>
    </div>
  );
}

export default function Proofs() {
  const [data, setData] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await getProofs();
      setData(res);
      setError(null);
      setSelectedId((cur) => cur || res.proofs?.[0]?.id || null);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!selectedId) return;
    let dead = false;
    getProof(selectedId)
      .then((r) => { if (!dead) setDetail(r.proof); })
      .catch((e) => setError(e.message));
    return () => { dead = true; };
  }, [selectedId]);

  const live = data?.livePrice;
  const contractRead = data?.contractRead;
  const proofs = data?.proofs || [];

  return (
    <div style={{ padding: "24px 24px 48px", display: "grid", gap: 18 }}>
      {error && (
        <div className="card" style={{ padding: 14, borderColor: "rgba(239,68,68,.4)" }}>
          <span className="mono" style={{ color: "#fca5a5", fontSize: 13 }}>{error}</span>
        </div>
      )}

      {/* Live oracle card */}
      <div className="card ex-card proof">
        <div className="card-head ex-card-head">
          <div className="ex-head-txt">
            <h2>◈ LedgerVM Price Oracle</h2>
            <p>
              The XLM price comes from LedgerVM: a RISC Zero zkVM proves the Stellar SDEX TWAP and VWAP of the
              XLM/USDC pair from signed ledger data, and LedgerVM&apos;s Soroban price contract accepts only valid
              proofs. USDC is held at a protected $1 peg — no other asset is priced by LedgerVM today.
            </p>
          </div>
          <span className={`live${live ? "" : " err"}`}><span className="pulse" />{live ? "live" : "offline"}</span>
        </div>
        <div className="card-body">
          <div className="status-chip">
            <span className="dot" />
            <span>pair XLM/USDC</span>
            <span>TWAP {live ? `$${live.twap}` : "…"}</span>
            <span>VWAP {live ? `$${live.vwap}` : "…"}</span>
            <span>ledgers {live ? `${live.startLedger}–${live.endLedger}` : "…"}</span>
            <span>source {live?.source ?? "…"}</span>
            <span className="status-note">read from Stellar testnet RPC</span>
          </div>

          <div className="proof-rows" style={{ marginTop: 14 }}>
            <Field k="LedgerVM repo" v={<a className="xlink" href="https://github.com/aagneye/ledgerVM" target="_blank" rel="noreferrer">github.com/aagneye/ledgerVM ↗</a>} mono={false} />
            <Field k="Price contract" v={<a className="xlink" href={`https://stellar.expert/explorer/testnet/contract/${data?.oracle || ""}`} target="_blank" rel="noreferrer">{data?.oracle} ↗</a>} />
            <Field k="Verifier contract" v={<a className="xlink" href={`https://stellar.expert/explorer/testnet/contract/${data?.verifier || ""}`} target="_blank" rel="noreferrer">{data?.verifier} ↗</a>} />
            <Field k="Lending pool" v={data?.pool ? <a className="xlink" href={`https://stellar.expert/explorer/testnet/contract/${data.pool}`} target="_blank" rel="noreferrer">{data.pool} ↗</a> : "—"} />
            <Field k="Pool reads oracle" v={contractRead ? `✓ price() = $${(Number(contractRead.xlmPrice) / 1e14).toFixed(5)} · proof ${shortHash(contractRead.journalDigest)}` : "contract read pending"} mono={false} />
            <Field k="Accepted in ledger" v={live?.acceptedAt ?? "—"} />
            <Field k="TWAP window" v={live ? `${fmtDate(Number(live.startMs))} → ${fmtDate(Number(live.endMs))}` : "—"} mono={false} />
            <Field k="Trades in window" v={live?.tradeCount ?? "—"} />
            <Field k="Journal digest" v={live?.journalDigest ?? "—"} />
            <Field k="Last read" v={live ? `${fmtDate(live.fetchedAt)} (${live.source})` : "—"} mono={false} />
          </div>
        </div>
      </div>

      {/* Proof list */}
      <div className="card ex-card">
        <div className="card-head ex-card-head">
          <div className="ex-head-txt">
            <h2>LedgerVM Proof Explorer</h2>
            <p>
              Real proof artifacts from LedgerVM. Local checks run here; the Groth16 proof itself is verified by
              LedgerVM&apos;s verifier contract when the price is submitted on Stellar.
            </p>
          </div>
          <span className="sub">{proofs.length} proof{proofs.length === 1 ? "" : "s"}</span>
        </div>
        <div className="card-body">
          <div className="list">
            {proofs.map((p) => (
              <div
                className="entry"
                key={p.id}
                style={{ cursor: "pointer", outline: selectedId === p.id ? "1px solid rgba(139,92,246,.6)" : "none", borderRadius: 10 }}
                onClick={() => setSelectedId(p.id)}
              >
                <div className="body">
                  <div className="l1">
                    <span className="sz">{p.title}</span>{" "}
                    <span className="pill" style={{ marginLeft: 8, color: "#6ee7b7", borderColor: "rgba(52,211,153,.35)" }}>
                      ✓ Accepted on-chain
                    </span>
                  </div>
                  <div className="l2">
                    <span>Price ${p.price} USDC/XLM</span>
                    <span>VWAP ${p.vwap}</span>
                    <span>Ledgers {p.startLedger}–{p.endLedger}</span>
                    <span>{p.tradeCount} trades</span>
                    <span className="mono">{shortHash(p.journalDigest)}</span>
                  </div>
                </div>
                <div className="pnl pos">
                  {p.localChecksPass ? "checks ✓" : "checks ✗"}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Proof detail */}
      {detail && (
        <div className="card ex-card proof">
          <div className="card-head ex-card-head">
            <div className="ex-head-txt">
              <h2>{detail.title}</h2>
              <p>{detail.description}</p>
            </div>
            <span className="live"><span className="pulse" />proof detail</span>
          </div>
          <div className="card-body">
            {/* Checks */}
            <div className="proof-rows">
              {detail.checks.map((c) => (
                <div className="proof-row" key={c.name}>
                  <span className="proof-k">{c.name}</span>
                  <span className={`proof-v ${c.pass ? "proof-ok" : "proof-err"}`} style={{ wordBreak: "break-all" }}>
                    {c.pass ? "✓ " : "✗ "}{c.detail}
                  </span>
                </div>
              ))}
              <div className="proof-row">
                <span className="proof-k">on-chain acceptance</span>
                <span className="proof-v proof-ok">
                  {detail.acceptedOnChain ? (
                    <>
                      ✓ accepted by price contract{" "}
                      <a className="xlink" href={detail.explorerContract} target="_blank" rel="noreferrer">{detail.priceContract.slice(0, 8)}… ↗</a>
                      {detail.txHash && (
                        <> · <a className="xlink" href={detail.explorerTx} target="_blank" rel="noreferrer">tx {detail.txHash.slice(0, 10)}… ↗</a></>
                      )}
                    </>
                  ) : "—"}
                </span>
              </div>
            </div>

            <div className="divider" />
            <div className="flabel">Public journal (decoded statement)</div>
            <div className="proof-rows" style={{ marginTop: 10 }}>
              <Field k="statement version" v={detail.journalFields.version} />
              <Field k="network" v={detail.network} />
              <Field k="quorum set hash" v={detail.journalFields.quorumSetHash} />
              <Field k="checkpoint id" v={detail.journalFields.checkpointId} />
              <Field k="ledgers" v={`${detail.startLedger} → ${detail.endLedger}`} mono={false} />
              <Field k="base asset in" v={detail.journalFields.base} mono={false} />
              <Field k="quote asset in" v={detail.journalFields.quote} />
              <Field k="TWAP (14 decimals)" v={`${detail.twap} = $${detail.price} USDC/XLM`} />
              <Field k="VWAP (14 decimals)" v={`${detail.vwapRaw} = $${detail.vwap}`} />
              <Field k="trade count" v={detail.tradeCount} />
              <Field k="base volume (1e-7 XLM)" v={detail.baseVolume} />
              <Field k="quote volume (1e-7 USDC)" v={detail.quoteVolume} />
              <Field k="TWAP start / end (ms)" v={`${detail.twapStartMs} → ${detail.twapEndMs}`} />
              <Field k="journal SHA-256" v={detail.journalDigest} />
              {detail.decodedByLedgerVm && (
                <Field
                  k="independent decode match"
                  v={`${detail.decodedByLedgerVm.matches ? "✓ matches LedgerVM test-data" : "✗ mismatch"} (TWAP ${detail.decodedByLedgerVm.twap})`}
                />
              )}
            </div>

            <div className="divider" />
            <div className="flabel">Proof artifact</div>
            <div className="proof-rows" style={{ marginTop: 10 }}>
              <Field k="guest image ID" v={detail.imageId} />
              <Field k="verifier selector" v={detail.selector} />
              <Field k="RISC Zero release" v={detail.risc0Version} />
              <Field k="trusted setup ID" v={detail.trustedSetupId} />
              <Field k="seal (prefix)" v={`${detail.seal.slice(0, 96)}… (${detail.seal.length / 2} bytes)`} />
              <Field k="proving time" v={detail.provingMetadata?.seconds != null ? `${detail.provingMetadata.seconds}s · ${detail.provingMetadata.total_cycles?.toLocaleString?.() ?? detail.provingMetadata.total_cycles} cycles` : "—"} mono={false} />
              <Field k="proved at" v={detail.provingMetadata?.finished_at ? fmtDate(detail.provingMetadata.finished_at * 1000) : "—"} mono={false} />
            </div>

            {detail.trades?.length > 0 && (
              <>
                <div className="divider" />
                <div className="flabel">Trades behind the price ({detail.trades.length})</div>
                <div className="list" style={{ marginTop: 10 }}>
                  {detail.trades.slice(0, 12).map((t, i) => {
                    const base = Number(t.base_amount) / 1e7;
                    const quote = Number(t.quote_amount) / 1e7;
                    return (
                      <div className="entry" key={i}>
                        <div className="body">
                          <div className="l1">
                            <span className="sz">Ledger {t.ledger} · tx {t.transaction} · op {t.operation}</span>
                          </div>
                          <div className="l2">
                            <span>{fmtNum(base, 4)} XLM</span>
                            <span>{fmtNum(quote, 4)} USDC</span>
                          </div>
                        </div>
                        <div className="pnl pos">${base > 0 ? (quote / base).toFixed(5) : "—"}</div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div className="tt-hint" style={{ marginTop: 14 }}>
              LedgerVM proof model: a RISC Zero zkVM runs a guest program that checks Stellar validator signatures and
              computes the SDEX TWAP/VWAP; its Groth16 proof and public journal are submitted to LedgerVM&apos;s price
              contract, which checks the journal limits and verifies the proof with the verifier contract before storing
              the price. The LedgerLend lending pool reads that price through <span className="mono">fresh_price()</span>.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
