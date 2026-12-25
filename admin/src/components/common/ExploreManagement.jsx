import { useEffect, useState } from "react";
import { cardColors } from "../../../../shared/explore.mjs";
import { exploreArtwork, getExploreCategories, orderApiEnabled, saveExploreCategory, uploadExploreArtwork } from "../../api/admin";
import "./ExploreManagement.css";

function Editor({ card, onCancel, onSaved }) {
  const [imageKey, setImageKey] = useState(card.imageKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function upload(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    setError("");
    if (file.type !== "image/png" || file.size > 512 * 1024) {
      setError("Choose a PNG up to 512 KB.");
      return;
    }
    setBusy(true);
    try { setImageKey((await uploadExploreArtwork(file)).imageKey); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { category } = await saveExploreCategory(card.code, {
        revision: card.revision, reason: data.get("reason"), imageKey,
        displayName: data.get("displayName"), description: data.get("description"),
        iconKey: data.get("iconKey"), sortOrder: Number(data.get("sortOrder")),
        visibleMobile: data.has("visibleMobile"), visibleWeb: data.has("visibleWeb"), active: data.has("active"),
      });
      onSaved(category);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <form onSubmit={save}>
    <fieldset disabled={busy}>
      <legend>Edit {card.displayName}</legend>
      <label>Display name<input required name="displayName" maxLength={40} defaultValue={card.displayName} /></label>
      <label>Description<textarea required name="description" maxLength={120} defaultValue={card.description} /></label>
      <label>Icon (emoji or short text)<input required name="iconKey" maxLength={12} defaultValue={card.iconKey} /></label>
      <label>Card image (public PNG, up to 512 × 512 and 512 KB)<input type="file" accept="image/png" onChange={upload} /></label>
      {imageKey && <div><img src={exploreArtwork(imageKey)} alt="Category preview" />
        <button type="button" onClick={() => setImageKey(null)}>Use icon instead</button></div>}
      <label>Display sequence<input type="number" name="sortOrder" required min="0" max="9999" defaultValue={card.sortOrder} /></label>
      <div className="explore-options">
        <label><input type="checkbox" name="visibleMobile" defaultChecked={card.visibleMobile} /> Mobile</label>
        <label><input type="checkbox" name="visibleWeb" defaultChecked={card.visibleWeb} /> Web</label>
        <label><input type="checkbox" name="active" disabled={!card.canActivate && !card.active} defaultChecked={card.active} /> Active</label>
      </div>
      {!card.canActivate && <small>Activation is unavailable until the service launches. Visible cards show “Coming soon”.</small>}
      {card.code === "order" && card.canActivate && <small>Activation opens the mobile catalogue. Wallet checkout also requires an enabled delivery policy.</small>}
      <label>Reason for change<input required name="reason" maxLength={250} /></label>
      {error && <p role="alert" className="admin-alert error">{error}</p>}
      <div className="explore-options">
        <button type="submit">{busy ? "Working…" : "Save changes"}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}

export default function ExploreManagement() {
  const [cards, setCards] = useState(null);
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    getExploreCategories().then(data => {
      if (current) setCards(data.categories);
    }).catch(failure => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [reload]);

  const refresh = () => {
    setSelected(null);
    setCards(null);
    setError("");
    setMessage("");
    setReload(value => value + 1);
  };
  function saved(category) {
    setSelected(null);
    setCards(cards.map(card => card.code === category.code ? category : card)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code)));
    setMessage(`${category.displayName} updated.`);
  }
  return <section className="explore-management" aria-label="Explore category management">
    {selected ? <Editor card={selected} onSaved={saved} onCancel={refresh} /> : <>
      <button type="button" onClick={refresh}>Reload categories</button>
      {message && <p role="status" className="admin-alert success">{message}</p>}
      {error ? <p role="alert" className="admin-alert error">{error}</p> : !cards && <p>Loading categories…</p>}
      <div className="explore-admin-grid">
        {cards?.map(card => <article key={card.code} style={{ background: cardColors(card.code).surface }}>
          {card.imageKey ? <img src={exploreArtwork(card.imageKey)} alt="" /> : <span aria-hidden="true">{card.iconKey}</span>}
          <h3>{card.sortOrder}. {card.displayName}</h3>
          <p>{card.description}</p>
          <small>{card.active && card.canActivate ? "Active" : "Coming soon"} · Mobile: {card.visibleMobile ? "Shown" : "Hidden"} · Web: {card.visibleWeb ? "Shown" : "Hidden"}</small>
          <button type="button" disabled={card.code === "order" && !orderApiEnabled} onClick={() => setSelected(card)}>Edit {card.displayName}</button>
        </article>)}
      </div>
    </>}
  </section>;
}
