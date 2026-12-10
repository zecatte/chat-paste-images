/* Chat Paste Images - share images in chat without uploading files.
 * The image is downscaled in the browser, encoded as WebP and embedded in the
 * chat message HTML as a data: URL. Nothing is written to the server's file system.
 * Foundry v13/v14. */
const MOD = "chat-paste-images";

Hooks.once("init", () => {
  game.settings.register(MOD, "maxDim", {
    name: "Longest side (pixels)", hint: "Pasted images are shrunk so their longest side is at most this.",
    scope: "world", config: true, type: Number, default: 1280,
    range: { min: 320, max: 2560, step: 64 }
  });
  game.settings.register(MOD, "maxKB", {
    name: "Maximum size (KB)", hint: "Quality is lowered, then size reduced, until the image fits. Larger values bloat the chat log.",
    scope: "world", config: true, type: Number, default: 300,
    range: { min: 50, max: 1000, step: 50 }
  });
});

Hooks.once("ready", () => {
  const isChat = (t) => !!(t && t.closest && t.closest("#chat, #chat-message, .chat-form, .chat-sidebar, [data-application-part='input']"));

  document.addEventListener("paste", (ev) => {
    if (!isChat(ev.target)) return;
    const files = [...(ev.clipboardData?.files ?? [])].filter(f => f.type.startsWith("image/"));
    if (!files.length) return;
    ev.preventDefault(); ev.stopPropagation();
    handleFile(files[0], ev.target);
  }, true);

  document.addEventListener("dragover", (ev) => {
    if (!isChat(ev.target)) return;
    if ([...(ev.dataTransfer?.types ?? [])].includes("Files")) {
      ev.preventDefault();
      ev.target.closest("#chat, .chat-sidebar")?.classList.add("cpi-dropping");
    }
  }, true);
  document.addEventListener("dragleave", (ev) => {
    document.querySelectorAll(".cpi-dropping").forEach(e => e.classList.remove("cpi-dropping"));
  }, true);
  document.addEventListener("drop", (ev) => {
    document.querySelectorAll(".cpi-dropping").forEach(e => e.classList.remove("cpi-dropping"));
    if (!isChat(ev.target)) return;
    const files = [...(ev.dataTransfer?.files ?? [])].filter(f => f.type.startsWith("image/"));
    if (!files.length) return;
    ev.preventDefault(); ev.stopPropagation();
    handleFile(files[0], ev.target);
  }, true);

  // Click to enlarge
  document.addEventListener("click", (ev) => {
    const img = ev.target?.closest?.("img.cpi-img");
    if (!img) return;
    ev.preventDefault();
    const ov = document.createElement("div");
    ov.className = "cpi-overlay";
    const big = document.createElement("img");
    big.src = img.src;
    ov.append(big);
    const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    ov.addEventListener("click", close);
    document.addEventListener("keydown", onKey, true);
    document.body.append(ov);
  });
});

async function shrink(file) {
  const maxDim = game.settings.get(MOD, "maxDim");
  const maxBytes = game.settings.get(MOD, "maxKB") * 1024;
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  let best = null;
  for (let pass = 0; pass < 8; pass++) {
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    cv.getContext("2d").drawImage(bmp, 0, 0, w, h);
    for (const q of [0.85, 0.7, 0.55, 0.4]) {
      const blob = await new Promise(r => cv.toBlob(r, "image/webp", q));
      if (!blob) throw new Error("WebP encoding not supported by this browser");
      best = { blob, w, h };
      if (blob.size <= maxBytes) { bmp.close?.(); return best; }
    }
    scale *= 0.8;
  }
  bmp.close?.();
  return best;
}

const toDataURL = (blob) => new Promise((res, rej) => {
  const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob);
});

async function handleFile(file, target) {
  let out;
  try { out = await shrink(file); }
  catch (e) { console.error(MOD, e); return ui.notifications.error("Chat Paste Images: could not read that image."); }
  const url = await toDataURL(out.blob);
  const kb = Math.round(out.blob.size / 1024);
  const rollMode = game.settings.get("core", "rollMode");
  const modeLabel = { publicroll: "everyone", gmroll: "the Keeper only", blindroll: "the Keeper only (blind)", selfroll: "you only" }[rollMode] ?? "everyone";
  const content = `<div class="cpi-preview"><img src="${url}"><div class="cpi-info">${out.w}x${out.h}, ${kb} KB. Will be shown to ${modeLabel} (chat roll mode).</div><input type="text" name="caption" placeholder="Optional caption" autofocus></div>`;
  const DialogV2 = foundry.applications.api.DialogV2;
  const caption = await DialogV2.wait({
    window: { title: "Share image in chat" },
    content,
    buttons: [
      { action: "send", label: "Send", icon: "fa-solid fa-paper-plane", default: true,
        callback: (ev, button, dialog) => (dialog.element ?? button.form).querySelector("[name=caption]").value ?? "" },
      { action: "cancel", label: "Cancel", callback: () => null }
    ],
    rejectClose: false
  });
  if (caption === null || caption === undefined) return;
  const esc = foundry.utils.escapeHTML ?? ((s) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])));
  const html = `<div class="cpi-wrap"><img class="cpi-img" src="${url}" alt="Shared image">${caption.trim() ? `<p class="cpi-caption">${esc(caption.trim())}</p>` : ""}</div>`;
  const data = { content: html, speaker: ChatMessage.getSpeaker(), author: game.user.id };
  try { (ChatMessage.implementation.applyRollMode ?? ChatMessage.applyRollMode).call(ChatMessage.implementation, data, rollMode); } catch (e) { /* send as public */ }
  await ChatMessage.create(data);
}
