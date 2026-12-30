import { useEffect, useRef, useState } from "react";
import { deliveryRequest as request } from "../../api/admin";
import "./ExploreManagement.css";
import "./OrderManagement.css";
import "./DeliveryManagement.css";

import deliverySlots from "../../../../shared/deliverySlots.json";

const accounts = "delivery-partners";
const funding = "dp/funding-authorizations";
const buyerPayments = "Student & Customer payments";
const payerLabels = { student: "Student", customer: "Customer" };
const date = value => `${new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`;
const money = value => `₹${value.toLocaleString("en-IN")}`;
const reason = <label>Reason<input name="reason" required maxLength={250} /></label>;

function RequestFunds({ partner, submit }) {
  return <form onSubmit={submit((fields) => {
    const { amount, sourceRef, reason, ...recipient } = fields;
    return [funding, { amount, sourceRef, reason, ...(partner
      ? { purpose: "DP_ADDITIONAL", dpId: partner.user._id }
      : { purpose: "DP_INITIAL", recipient }) }];
  })}>
    <fieldset><legend>{partner ? `Fund ${partner.partnerCode}` : "New partner and opening credit"}</legend>
      {!partner && <>
        <label>Full name<input name="name" required maxLength={100} /></label>
        <label>Partner code<input name="partnerCode" required pattern="[A-Za-z0-9_\-]+" maxLength={40} /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>International mobile<input name="phone" type="tel" placeholder="+91…" required /></label>
      </>}
      <label>Amount (INR)<input name="amount" type="number" min="1" step="1" required /></label>
      <label>Unique funding reference<input name="sourceRef" required maxLength={100} /></label>
      {reason}
      <p>A different authorized admin must approve this amount. Then return to Funding → APPROVED to {partner ? "post the credit" : "create the partner with the opening balance"}.</p>
      <button>Request independent approval</button>
    </fieldset>
  </form>;
}

function Workspace({ access, tab, select, target }) {
  const can = scope => access.scopes.includes(scope);
  const [cursor, setCursor] = useState("");
  const [partnerCursor, setPartnerCursor] = useState("");
  const [filter, setFilter] = useState("REQUESTED");
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [revision, refresh] = useState(0);
  const partnerPath = `${accounts}/${target?.user?._id}`;
  useEffect(() => {
    let current = true;
    async function load() {
      const page = path => request(`${path}${cursor ? `${path.includes("?") ? "&" : "?"}before=${cursor}` : ""}`);
      switch (tab) {
        case "Overview": return request("dp/overview");
        case "Accounts": return page(accounts);
        case "Create partner": return {};
        case "Funding": return page(`${funding}?status=${filter}`);
        case "Wallet": {
          const [wallet, history] = await Promise.all([request(`${partnerPath}/wallet`),
            request(`${partnerPath}/transactions?${new URLSearchParams(cursor ? { cursor } : {})}`)]);
          return { ...wallet, ...history };
        }
        case "Activity": return page(`dp/orders/${target.orderNo}/events`);
        case "Unassigned":
        case "Assigned": {
          const [jobs, available] = await Promise.all([page(`dp/orders?queue=${tab.toLowerCase()}`),
            request(`dp/available-partners${partnerCursor ? `?before=${partnerCursor}` : ""}`)]);
          return { ...jobs, available: available.partners };
        }
        case "Collection cases": return page("dp/cases");
        case "Vendor payments": return page("dp/vendor-payments");
        case buyerPayments: return page("dp/customer-payments");
        case "Deliveries": return page("dp/deliveries");
        default: throw new Error("Unknown delivery view.");
      }
    }
    load().then(result => { if (current) setData(result); }).catch(err => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [tab, cursor, partnerCursor, revision, filter, partnerPath, target]);

  function reload(before = "") {
    setError(""); setData(null); setCursor(before); refresh(value => value + 1);
  }
  const submit = build => async event => {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    lock.current = true;
    setBusy(true); setError(""); setMessage("");
    try {
      const [path, body] = build(Object.fromEntries(new FormData(form)), event.nativeEvent.submitter?.value);
      const result = await request(path, body);
      form.reset();
      setMessage(result.invitationStatus === "DELIVERY_FAILED" ? "Saved, but email failed. Reissue the invitation from Accounts."
        : result.transaction ? `Posted ${money(result.transaction.amount)} · ${result.transaction._id}`
          : result.funding ? `${result.funding.sourceRef} · ${result.funding.status}` : "Change saved.");
      reload();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); lock.current = false; }
  };
  const rows = data && (data.partners || data.requests || data.orders || data.transactions || data.events ||
    data.payments || data.deliveries || data.cases);
  const last = rows?.at(-1);
  const next = data?.nextBefore || data?.nextCursor || (data?.more && (last?.order?._id || last?.user?._id)) ||
    (rows?.length === 30 && last?._id);
  return <>
    <div className="explore-options">
      <h2>{tab} {target?.partnerCode || target?.orderNo}</h2>
      {tab === "Funding" && <select aria-label="Funding status" value={filter} onChange={e => { setFilter(e.target.value); reload(); }}>
        {["REQUESTED", "APPROVED", "CONSUMED", "REJECTED"].map(state => <option key={state}>{state}</option>)}
      </select>}
      <button disabled={busy} onClick={() => reload()}>Refresh</button>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="admin-alert error">{error}</p>}
    {!data && !error && <p>Loading…</p>}
    {rows?.length === 0 && <p>No records on this page.</p>}
    <fieldset className="dp-content" disabled={busy}>
      {data?.activity && <>
        <div className="explore-admin-grid">
          {[["Available partners", data.available], ["Awaiting assignment", data.pending], ["Open cases", data.openCases],
            ["Delivered", data.delivered], ["Cancelled", data.cancelled]].map(([title, count]) =>
            <article key={title}><strong>{title}</strong><span>{count}</span></article>)}
        </div>
        <h2>Assignment totals · 30 most recently active partners</h2>
        {data.activity.map(item => <article key={item._id}><h3>{item.partnerCode} · {date(item.lastActivity)}</h3>
          <p>Open {item.active} · Completed {item.completed} · Cancelled {item.cancelled}</p></article>)}
      </>}
      {tab === "Create partner" && <RequestFunds submit={submit} />}
      {data?.partners?.map(p => {
        const path = `${accounts}/${p.user._id}`;
        return <article key={p.user._id}>
          <h3>{p.partnerCode} · {p.user.name}</h3>
          <p>{p.status} · {p.availability} · {p.user.email} · {p.user.phone}</p>
          <button onClick={() => select("Wallet", p)}>Wallet &amp; transactions</button>
          {p.status === "INVITED" && can("fund") && <form onSubmit={submit(() => [`${path}/invitation`, {}])}><button>Reissue enrollment email</button></form>}
          {can("manage") && p.status !== "INVITED" && <form onSubmit={submit(fields =>
            [`${path}/access`, { ...fields, expectedVersion: p.version }])}>
            <fieldset><legend>Access control</legend>
              <label>Action<select name="action" required defaultValue=""><option value="">Choose…</option>
                {p.status === "ACTIVE" ? <><option value="suspend">Suspend</option><option value="deactivate">Deactivate</option>
                  <option value="reset">Reset credentials and device</option></> : <option value="reactivate">Reactivate</option>}
              </select></label>{reason}<button>Confirm access change</button>
            </fieldset>
          </form>}
        </article>;
      })}
      {tab === "Wallet" && data && <>
        <h3>Balance {money(data.balance)} · Available {money(data.available)}</h3>
        {can("fund") && target.status === "ACTIVE" && <RequestFunds partner={target} submit={submit} />}
      </>}
      {data?.requests?.map(r => <article key={r._id}>
        <h3>{r.sourceRef} · {money(r.amount)} · {r.status}</h3>
        <p>{r.recipient?.partnerCode ? `${r.recipient.partnerCode} · ${r.recipient.name} · ${r.recipient.email} · ${r.recipient.phone}` : `Partner ID: ${r.dpId}`}</p>
        <p>{r.reason} · Expires {date(r.expiresAt)} · Requested by {r.requestedBy}</p>
        {r.decisionReason && <p>{r.decisionReason} · Reviewed by {r.decidedBy}</p>}
        {r.transactionId && <p>Transaction {r.transactionId}</p>}
        {r.status === "REQUESTED" && can("approve") && access.actor !== r.requestedBy &&
          <form onSubmit={submit((fields, action) => [`${funding}/${r._id}/${action}`, fields])}>
            <fieldset>{reason}<button value="approve">Approve</button><button value="reject">Reject</button></fieldset>
          </form>}
        {r.status === "APPROVED" && can("fund") && access.actor === r.requestedBy &&
          <form onSubmit={submit(() => [r.purpose === "DP_INITIAL" ? accounts : `${accounts}/${r.dpId}/credits`,
            { fundingId: r._id, idempotencyKey: `dp-funding-${r._id}` }])}>
            <button>Confirm {money(r.amount)} credit{r.purpose === "DP_INITIAL" && " and create account"}</button>
          </form>}
      </article>)}
      {data?.orders && <div className="explore-options">
        {partnerCursor && <button onClick={() => { setPartnerCursor(""); reload(cursor); }}>First partners</button>}
        {data.available.length === 30 && <button onClick={() => { setPartnerCursor(data.available.at(-1)._id); reload(cursor); }}>Next partners</button>}
      </div>}
      {data?.orders?.map(o => <article key={o._id}>
        <h3>{o.orderNo} · {money(o.vendorDue)}</h3>
        {o.deliveryFrom && <p>Target: {new Date(o.deliveryFrom).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })} (IST) or earlier</p>}
        {o.preferredSlot && <p>Preferred delivery: {deliverySlots[o.preferredSlot]} IST</p>}
        <p>{o.activeAssignmentId?.state || "Unassigned"} {o.activeAssignmentId?.dpId} · Vendor {o.vendorState} · Stock {o.stockState}</p>
        <button onClick={() => select("Activity", o)}>Activity</button>
        {["PENDING", "FAILED"].includes(o.vendorState) && <form onSubmit={submit(({ reason, dpId }, action) =>
          [`dp/orders/${o.orderNo}/${action}`, { expectedVersion: o.version, reason, idempotencyKey: crypto.randomUUID(),
            ...(action !== "cancel" && { dpId }) }])}>
          <fieldset><label>Available partner<select required name="dpId" defaultValue=""><option value="">Choose…</option>
            {data.available.map(p => <option key={p._id} value={p._id}>{p.partnerCode}</option>)}</select></label>
            {reason}<button value={o.activeAssignmentId ? "reassign" : "assign"}>{o.activeAssignmentId ? "Reassign" : "Assign"}</button>
            <button value="cancel" formNoValidate>Cancel order</button>
          </fieldset>
        </form>}
      </article>)}
      {data?.cases?.map(c => <article key={c._id}><h3>{c.orderId.orderNo} · {c.kind}</h3>
        {c.orderId.items.map(i => <p key={i.variantId}>{i.sku}: expected {i.quantity}, counted {c.observedLines.find(l => l.variantId === i.variantId)?.quantity}</p>)}
        <p>The assigned partner can confirm the complete pickup. No approval is required.</p>
      </article>)}
      {data?.deliveries?.map(d => <article key={d.assignmentId}><h3>{d.order.orderNo} · {money(d.order.totals.payable)}</h3>
        <p>{date(d.handedOverAt)} · Partner {d.dpId} · Payment {d.buyerTxId}</p>
        <button onClick={() => select("Activity", d.order)}>Activity</button></article>)}
      {(data?.events || data?.transactions || data?.payments)?.map(r => <article key={r._id}>
        <h3>{r.orderId?.orderNo} {tab === buyerPayments ? payerLabels[r.payerRole] || "Buyer role unavailable" : r.eventType || r.purpose || r.leg} · {r.direction || r.status || r.result?.state} {r.amount && money(r.amount)}</h3>
        <p>{date(r.createdAt)} · {r.dpId} · {r.transactionId || r._id} {r.reasonCode || r.reason}</p>
      </article>)}
      {cursor && <button onClick={() => reload()}>First page</button>}
      {next && <button onClick={() => reload(next)}>Next page</button>}
    </fieldset>
  </>;
}

export default function DeliveryManagement() {
  const [access, setAccess] = useState(null);
  const [error, setError] = useState("");
  const [view, setView] = useState({});
  useEffect(() => {
    let live = true;
    request("dp/access").then(result => { if (live) setAccess(result); }).catch(err => { if (live) setError(err.message); });
    return () => { live = false; };
  }, []);
  if (!access) return <p role="status">{error || "Checking delivery permissions…"}</p>;
  const can = scope => access.scopes.includes(scope);
  const tabs = [
    ...(access.dispatch && can("dispatch") ? ["Overview"] : []),
    ...(access.funding && can("read") ? ["Accounts"] : []),
    ...(access.funding && can("fund") ? ["Create partner"] : []),
    ...(access.funding && can("read") ? ["Funding"] : []),
    ...(access.dispatch && can("dispatch") ? ["Unassigned", "Assigned", ...(access.collection ? ["Collection cases"] : []), "Deliveries"] : []),
    ...(access.dispatch && can("read") ? ["Vendor payments", buyerPayments] : []),
  ];
  const tab = view.tab || tabs[0];
  const select = (tab, target) => setView({ tab, target });
  return <section className="explore-management order-catalog dp-management" aria-label="Delivery partners">
    <nav aria-label="Partner tools">{tabs.map(name => <button key={name} aria-pressed={name === tab} onClick={() => select(name)}>{name}</button>)}</nav>
    {tab ? <Workspace key={tab} access={access} tab={tab} target={view.target} select={select} /> : <p>No delivery tools available for these permissions.</p>}
  </section>;
}
