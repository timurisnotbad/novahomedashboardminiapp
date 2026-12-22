/* Phones send 5–12 MB photos (HEIC on iPhones): shrink to a readable JPEG before the upload. Shared by the CRM and the guest page. */
window.NHshrink = async function (file) {
  try {
    const url = URL.createObjectURL(file), im = new Image();
    await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = url; });
    const k = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement("canvas");
    c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    return (await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.88))) || file;
  } catch (e) { return file; }
};
