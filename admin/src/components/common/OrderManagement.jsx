import { useEffect, useState } from "react";
import { exploreArtwork, getOrderCatalog, getStockHistory, saveOrderRecord, uploadExploreArtwork } from "../../api/admin";
import "./ExploreManagement.css";
import "./OrderManagement.css";

const titles = { categories: "category", products: "product", variants: "pack", inventory: "stock" };

function Editor({ editor, categories, close }) {
  const { kind, row, product, pack } = editor;
  const category = kind === "categories";
  const listing = kind === "products";
  const stock = kind === "inventory";
  const [images, setImages] = useState(row?.images || (row?.imageKey ? [{ imageKey: row.imageKey }] : []));
  const [action, setAction] = useState("RECEIVE");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [operationKey] = useState(() => stock ? crypto.randomUUID() : null);
  const toggle = ["PAUSE", "RESUME"].includes(action);

  async function upload(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    setError("");
    if (file.type !== "image/png" || file.size > 512 * 1024) return setError("Choose a PNG up to 512 KB.");
    setBusy(true);
    try {
      const { imageKey } = await uploadExploreArtwork(file);
      if (images.some(image => image.imageKey === imageKey)) return setError("This image is already selected.");
      setImages([...images, { imageKey }]);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = Object.fromEntries(data);
    if (row) body.version = row.version;
    for (const field of ["sortOrder", "packSize", "price"]) {
      if (data.has(field)) body[field] = Number(data.get(field));
    }
    if (category || kind === "variants") body.active = data.has("active");
    if (category) {
      body.archived = data.has("archived");
      body.imageKey = images[0]?.imageKey || null;
    }
    if (listing) body.images = images.map(({ imageKey, alt }, position) => ({ imageKey, alt: alt || body.name, position }));
    let path = row ? `${kind}/${row._id}` : kind;
    if (kind === "variants" && !row) path = `products/${product._id}/variants`;
    if (stock) {
      path = `inventory/${pack._id}/adjustments`;
      body.operationKey = operationKey;
      body.delta = toggle ? 0 : Number(body.delta) * (action === "LOSS" ? -1 : 1);
    }
    setBusy(true);
    setError("");
    try {
      await saveOrderRecord(path, body, Boolean(row) && !stock);
      close("Changes saved.");
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <form onSubmit={submit}>
    <fieldset disabled={busy}>
      <legend>{stock ? "Adjust" : row ? "Edit" : "New"} {titles[kind]} {product && `· ${product.name}`}</legend>
      {stock ? <>
        <strong>{pack.sku} · {row.onHand} on hand · {row.reserved} reserved</strong>
        <label>Action<select name="type" value={action} onChange={event => setAction(event.target.value)}>
          <option value="RECEIVE">Receive stock</option><option value="LOSS">Record loss</option>
          <option value="CORRECTION">Correct stock (+ or -)</option>
          {row.salesPaused ? <option value="RESUME">Resume sales</option> : <option value="PAUSE">Pause sales</option>}
        </select></label>
        {!toggle && <label>Pack count change<input name="delta" type="number" step="1" min={action === "CORRECTION" ? undefined : 1} required /></label>}
      </> : <>
        {category || listing ? <>
          {!row && <label>Code<input required name="code" pattern="[a-z0-9][a-z0-9\-]*" placeholder="e.g. fresh-fruit" /></label>}
          <label>Name<input required name="name" defaultValue={row?.name} maxLength={100} /></label>
          <label>Description<textarea name="description" maxLength={1000} defaultValue={row?.description} /></label>
          {category ? <>
            <label>Icon<input required name="icon" defaultValue={row?.icon} /></label>
            {row && <label><input type="checkbox" name="archived" defaultChecked={Boolean(row.archivedAt)} /> Archived (disables category)</label>}
          </> : <>
            <label>Category<select name="categoryId" required defaultValue={row?.categoryId || editor.categoryId || ""}>
              <option value="">Choose a category</option>
              {categories.filter(c => !c.archivedAt || c._id === row?.categoryId).map(c => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select></label>
            <label>Status<select name="status" defaultValue={row?.status || "DRAFT"}>
              {["DRAFT", "ACTIVE", "INACTIVE", "ARCHIVED"].map(status =>
                <option key={status} disabled={!row && status === "ACTIVE"}>{status}</option>)}
            </select></label>
            <small>Activate the category and add a photo and an active pack before activating this product.</small>
          </>}
          <div className="explore-options">{images.map(({ imageKey }, index) => <div key={imageKey}>
            <img src={exploreArtwork(imageKey)} alt={`Preview ${index + 1}`} />
            <button type="button" onClick={() => setImages(images.filter(i => i.imageKey !== imageKey))}>Remove</button>
            {index > 0 && <button type="button" onClick={() => setImages([images[index], ...images.filter(i => i.imageKey !== imageKey)])}>Make primary</button>}
          </div>)}</div>
          {images.length < (category ? 1 : 8) && <label>Public PNG (up to 512 × 512 and 512 KB)<input type="file" accept="image/png" onChange={upload} /></label>}
        </> : <>
          {row ? <strong>{row.sku} · {row.packSize} {row.unit}</strong> : <>
            <label>SKU<input required name="sku" /></label>
            <label>Pack size<input type="number" name="packSize" min="1" required /></label>
            <label>Unit<select name="unit">{["g", "kg", "piece", "packet", "ml", "litre"].map(unit => <option key={unit}>{unit}</option>)}</select></label>
          </>}
          <label>Price per pack (INR)<input name="price" required inputMode="numeric" pattern="[0-9]+" defaultValue={row?.price} /></label>
        </>}
        <label>Display sequence<input name="sortOrder" type="number" required min="0" defaultValue={row?.sortOrder ?? 0} /></label>
        {!listing && <label><input type="checkbox" name="active" defaultChecked={row?.active} /> Active</label>}
      </>}
      <label>Reason for change<input name="reason" required maxLength={250} /></label>
      {error && <p role="alert" className="admin-alert error">{error}</p>}
      <div className="explore-options"><button type="submit">{busy ? "Working…" : "Save changes"}</button>
        <button type="button" onClick={() => close("")}>Cancel and reload</button></div>
    </fieldset>
  </form>;
}

function History({ pack, close }) {
  const [rows, setRows] = useState([]);
  const [more, setMore] = useState(false);
  const [before, setBefore] = useState();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    getStockHistory(pack._id, before).then(data => {
      if (!current) return;
      setRows(previous => [...previous, ...data.movements]);
      setMore(data.more);
    }).catch(failure => { if (current) setError(failure.message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [pack._id, before]);
  return <>
    <button onClick={() => close("")}>Back to catalogue</button>
    <h2>Stock history · {pack.sku}</h2>
    {error && <p role="alert">{error}</p>}
    {rows.map(m => <article key={m._id}>
      <strong>#{m.sequence} · {m.type} · {m.deltaOnHand > 0 ? "+" : ""}{m.deltaOnHand} packs</strong>
      <p>{m.reason} · {new Date(m.createdAt).toLocaleString()}</p>
      <small>After: {m.after.onHand} on hand · {m.after.reserved} reserved · {m.after.sold} sold</small>
    </article>)}
    {loading ? <p>Loading history…</p> : !error && !rows.length && <p>No stock movements yet.</p>}
    {more && !error && <button disabled={loading} onClick={() => {
      setLoading(true);
      setBefore(rows.at(-1).sequence);
    }}>Load older movements</button>}
  </>;
}

export default function OrderManagement() {
  const [data, setData] = useState(null);
  const [categoryId, setCategoryId] = useState("");
  const [editor, setEditor] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    let current = true;
    getOrderCatalog().then(result => { if (current) setData(result); })
      .catch(failure => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [refresh]);
  function close(text) {
    setEditor(null);
    setMessage(text);
    setError("");
    setData(null);
    setRefresh(n => n + 1);
  }
  const selected = data?.categories.find(c => c._id === categoryId);
  const products = data?.products.filter(p => !categoryId || p.categoryId === categoryId);
  const inventory = new Map(data?.inventory.map(i => [i.variantId, i]));
  return <section className="explore-management order-catalog" aria-label="Order catalogue">
    {editor?.kind === "history" ? <History pack={editor.pack} close={close} /> :
      editor ? <Editor editor={editor} categories={data.categories} close={close} /> : <>
        <p>Manage products and stock here. See Orders for order IDs and payment status.</p>
        <div className="explore-options">
          <button onClick={() => close("")}>Reload</button>
          {data && <button onClick={() => setEditor({ kind: "categories" })}>New category</button>}
          {data && <button onClick={() => setEditor({ kind: "products", categoryId })}>New product</button>}
        </div>
        {message && <p role="status" className="admin-alert success">{message}</p>}
        {error ? <p role="alert" className="admin-alert error">{error}</p> : !data && <p>Loading catalogue…</p>}
        {data && <>
          <h2>Categories</h2>
          <div className="explore-options">
            <select aria-label="Filter by category" value={categoryId} onChange={event => setCategoryId(event.target.value)}>
              <option value="">All categories</option>
              {data.categories.map(c => <option key={c._id} value={c._id}>{c.name} · {c.archivedAt ? "Archived" : c.active ? "Active" : "Inactive"}</option>)}
            </select>
            {selected && <button onClick={() => setEditor({ kind: "categories", row: selected })}>Edit category</button>}
          </div>
          <h2>Products ({products.length})</h2>
          {!products.length && <p>No products here yet. Create a draft, then add packs and stock.</p>}
          {products.map(product => <article key={product._id}>
            <div className="explore-options">
              {product.images[0] && <img src={exploreArtwork(product.images[0].imageKey)} alt={product.images[0].alt} />}
              <div><h3>{product.name}</h3><small>{data.categories.find(c => c._id === product.categoryId)?.name} · {product.code} · {product.status}</small></div>
              <button onClick={() => setEditor({ kind: "products", row: product })}>Edit product</button>
              {product.status !== "ARCHIVED" && <button onClick={() => setEditor({ kind: "variants", product })}>Add pack</button>}
            </div>
            {data.variants.filter(v => v.productId === product._id).map(pack => {
              const row = inventory.get(pack._id);
              return <div className="order-pack" key={pack._id}>
                <strong>{pack.sku} · {pack.packSize} {pack.unit} · ₹{pack.price} · {pack.active ? "Active" : "Inactive"}</strong>
                <p>{row ? `${row.onHand - row.reserved} available · ${row.reserved} reserved · ${row.sold} sold${row.salesPaused ? " · Sales paused" : ""}` : "Inventory missing"}</p>
                <div className="explore-options">
                  {product.status !== "ARCHIVED" && <button onClick={() => setEditor({ kind: "variants", row: pack, product })}>Edit pack</button>}
                  {row && <button onClick={() => setEditor({ kind: "inventory", row, pack, product })}>Adjust stock</button>}
                  {row && <button onClick={() => setEditor({ kind: "history", pack })}>History</button>}
                </div>
              </div>;
            })}
          </article>)}
        </>}
      </>}
  </section>;
}
