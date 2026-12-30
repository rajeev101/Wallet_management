import { useEffect, useState } from "react";
import deliverySlots from "../../../../shared/deliverySlots.json";
import { getOrder, getOrders, saveOrderRecord } from "../../api/admin";
import "./ExploreManagement.css";
import "./OrderManagement.css";

const next = { PLACED: "CONFIRMED", CONFIRMED: "PROCESSING", PROCESSING: "DELIVERED" };

function Details({ orderNo, close }) {
  const [order, setOrder] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    getOrder(orderNo).then(result => { if (current) setOrder(result.order); })
      .catch(failure => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [orderNo]);
  async function advance(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const reason = new FormData(form).get("reason");
    setBusy(true);
    setError("");
    try {
      const result = await saveOrderRecord(`orders/${orderNo}`, { version: order.version, status: next[order.status], reason }, true);
      form.reset();
      setOrder(result.order);
    } catch (failure) {
      setError(failure.message);
      setOrder(null);
      try {
        setOrder((await getOrder(orderNo)).order);
      } catch (reloadError) {
        setError(`${failure.message} Refresh failed: ${reloadError.message}`);
      }
    }
    finally { setBusy(false); }
  }
  const address = order?.delivery;
  return <>
    <button disabled={busy} onClick={close}>Back to orders</button>
    <h2>{orderNo}</h2>
    {error && <p role="alert" className="admin-alert error">{error}</p>}
    {!order && !error && <p>Loading order…</p>}
    {order && <>
      <article>
        <h3>{order.status} · {order.paymentStatus} · ₹{order.totals.payable}</h3>
        {order.preferredSlot && <p>Preferred delivery: {deliverySlots[order.preferredSlot]} IST</p>}
        {order.paymentId ? <p>Transaction: {order.paymentId}</p> : order.workflow ? <p>Customer payment pending.</p> : <p>No payment taken. Stock not reserved.</p>}
        {order.items.map(line => <p key={line.variantId}>{line.productName} · {line.sku} · {line.packSize} {line.unit} · {line.quantity} × ₹{line.unitPrice} = ₹{line.lineTotal}</p>)}
        <strong>Subtotal ₹{order.totals.subtotal} · Delivery ₹{order.totals.deliveryCharge}</strong>
      </article>
      <article>
        <h3>{address.recipientName} · {address.mobile}</h3>
        <p>{[address.house, address.streetArea, address.landmark, address.city, address.state, address.pincode].filter(Boolean).join(", ")}</p>
        {order.history.map(event => <p key={event.status}>{event.status} · {new Date(event.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</p>)}
      </article>
      {!order.workflow && order.paymentStatus === "PAID" && next[order.status] && <form onSubmit={advance}>
        <fieldset disabled={busy}>
          <legend>Update order</legend>
          <label>Reason for change<input required name="reason" maxLength={250} /></label>
          {next[order.status] === "DELIVERED" && <label><input type="checkbox" required /> Delivery complete. Deduct reserved packs from stock.</label>}
          <button type="submit">Mark {next[order.status]}</button>
        </fieldset>
      </form>}
    </>}
  </>;
}

export default function OrderProcessing() {
  const [filters, setFilters] = useState({});
  const [selected, setSelected] = useState("");
  const [page, setPage] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (selected) return;
    let current = true;
    getOrders(filters).then(result => { if (current) setPage(result); })
      .catch(failure => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [filters, selected]);
  function load(query) {
    setPage(null);
    setError("");
    setSelected("");
    setFilters(query);
  }
  return <section className="explore-management order-catalog" aria-label="Orders">
    {selected ? <Details orderNo={selected} close={() => load({ ...filters })} /> : <>
      <form className="explore-options" onSubmit={event => {
        event.preventDefault();
        load(Object.fromEntries(new FormData(event.currentTarget)));
      }}>
        <label>Order number<input name="orderNo" defaultValue={filters.orderNo} /></label>
        <label>Status<select name="status" defaultValue={filters.status}>
          <option value="">All orders</option>
          {[...Object.keys(next), "DELIVERED"].map(status => <option key={status}>{status}</option>)}
        </select></label>
        <button type="submit">Search / reload</button>
      </form>
      {error && <p role="alert" className="admin-alert error">{error}</p>}
      {!error && !page && <p>Loading orders…</p>}
      {page?.orders.length === 0 && <p>No matching orders.</p>}
      {page?.orders.map(order => <article key={order.orderNo}>
        <h3>{order.orderNo} · {order.status}</h3>
        {order.preferredSlot && <p>Preferred delivery: {deliverySlots[order.preferredSlot]} IST</p>}
        <p>{new Date(order.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST · {order.paymentStatus} · ₹{order.totals.payable}</p>
        <button onClick={() => setSelected(order.orderNo)}>View order</button>
      </article>)}
      {page?.more && <button onClick={() => load({ ...filters, before: page.orders.at(-1)._id })}>Older orders</button>}
    </>}
  </section>;
}
