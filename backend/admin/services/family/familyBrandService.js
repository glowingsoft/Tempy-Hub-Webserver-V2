const { Branch } = require("@models/Branch");
const { AppError } = require("@services/_errors/AppError");
const { toObjectId } = require("@appServices/family/familyPipeline");
const { toPublicImageUrl } = require("@utils/imageHelper");
const { resolveSite } = require("./familySite");

const MAX_ITEMS = 4;
const MAX_HEADING = 40;
const MAX_TITLE = 40;
const MAX_KEY = 500;
const DEFAULT_HEADING = "Our values";
const HEX = /^#([0-9a-fA-F]{6})$/;
const COLOR_KEYS = ["primary", "accent", "headerText"];
const DEFAULT_COLORS = {
  primary: "#1f3a5f",
  accent: "#c8553d",
  headerText: "#ffffff",
};

const emptyBrand = () => ({
  logoKey: "",
  logoUrl: "",
  heading: DEFAULT_HEADING,
  items: [],
  colors: { ...DEFAULT_COLORS },
});

const hexOf = (value) => {
  if (typeof value !== "string" || !HEX.test(value.trim()))
    throw new AppError("family_brand_colors_invalid", 400);
  return `#${HEX.exec(value.trim())[1].toLowerCase()}`;
};

const snapshotColors = (colors = {}) => ({
  primary: colors.primary ? hexOf(colors.primary) : DEFAULT_COLORS.primary,
  accent: colors.accent ? hexOf(colors.accent) : DEFAULT_COLORS.accent,
  headerText: colors.headerText
    ? hexOf(colors.headerText)
    : DEFAULT_COLORS.headerText,
});

const channel = (hex, shift) =>
  parseInt(hex.slice(1 + shift, 3 + shift), 16);

const mixHex = (from, to, amount) => {
  const mix = (shift) => {
    const a = channel(from, shift);
    const b = channel(to, shift);
    return Math.round(a + (b - a) * amount)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${mix(0)}${mix(2)}${mix(4)}`;
};

const snapshotBrand = (brand = {}) => ({
  logoKey: brand.logoKey || "",
  logoUrl: brand.logoUrl || "",
  heading: brand.heading || DEFAULT_HEADING,
  items: Array.isArray(brand.items)
    ? brand.items.map((item) => ({
        icon: item.icon || "",
        title: item.title,
      }))
    : [],
  colors: snapshotColors(brand.colors),
});

const pdfColors = (brand = {}) => {
  const { primary, accent, headerText } = snapshotBrand(brand).colors;
  return {
    navy: primary,
    accent,
    headerText,
    headerMuted: mixHex(headerText, primary, 0.35),
    soft: mixHex(primary, "#ffffff", 0.88),
    ink: "#1a1a1a",
    muted: "#555555",
    line: "#d9dde4",
    placeholder: "#dfe5ec",
    cream: "#f0ede6",
  };
};

const presentBrand = (brand = {}) => {
  const snap = snapshotBrand(brand);
  return {
    heading: snap.heading,
    items: snap.items.map((item) => ({
      title: item.title,
      icon: item.icon ? toPublicImageUrl(item.icon) : "",
    })),
    logo: snap.logoKey ? toPublicImageUrl(snap.logoKey) : "",
    hasLogo: Boolean(snap.logoKey),
    colors: snap.colors,
  };
};

const presentSiteBrand = ({ branchId, homeName, brand }) => ({
  branchId,
  homeName: homeName || "",
  ...presentBrand(brand),
});

const cut = (value, max, required) => {
  if (value === undefined || value === null)
    throw new AppError("family_brand_text_invalid", 400);
  if (typeof value !== "string")
    throw new AppError("family_brand_text_invalid", 400);
  const text = value.replace(/\s+/g, " ").trim();
  if (required && !text) throw new AppError("family_brand_text_required", 400);
  if (text.length > max)
    throw new AppError("family_brand_text_too_long", 400, { max });
  return text;
};

const parseLogoKey = (value) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string")
    throw new AppError("family_brand_logo_invalid", 400);
  let key = value.trim();
  if (!key) return "";
  const base = String(process.env.S3_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (base && key.startsWith(base)) key = key.slice(base.length);
  key = key.replace(/^\/+/, "");
  if (!key || key.length > MAX_KEY || key.includes(".."))
    throw new AppError("family_brand_logo_invalid", 400);
  return key;
};

const parseItems = (value) => {
  if (value === undefined || value === null || value === "") return undefined;
  let list = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      throw new AppError("family_brand_items_invalid", 400);
    }
  }
  if (!Array.isArray(list) || list.length > MAX_ITEMS)
    throw new AppError("family_brand_items_invalid", 400, { max: MAX_ITEMS });

  return list.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new AppError("family_brand_items_invalid", 400);
    const icon = parseLogoKey(item.icon ?? "");
    return {
      icon: icon || "",
      title: cut(item.title, MAX_TITLE, true),
    };
  });
};

const parseColors = (value, fields = {}) => {
  const fromFields = COLOR_KEYS.some((key) => fields[key] !== undefined);
  if (
    (value === undefined || value === null || value === "") &&
    !fromFields
  )
    return undefined;

  let raw = value;
  if (typeof value === "string" && value) {
    try {
      raw = JSON.parse(value);
    } catch {
      throw new AppError("family_brand_colors_invalid", 400);
    }
  }
  if (raw && (typeof raw !== "object" || Array.isArray(raw)))
    throw new AppError("family_brand_colors_invalid", 400);

  const merged = { ...(raw || {}) };
  for (const key of COLOR_KEYS) {
    if (fields[key] !== undefined && fields[key] !== "") merged[key] = fields[key];
  }
  const colors = {};
  for (const key of COLOR_KEYS) {
    if (merged[key] === undefined || merged[key] === "") continue;
    colors[key] = hexOf(merged[key]);
  }
  return Object.keys(colors).length ? colors : undefined;
};

const truthy = (value) => value === true || value === "true";

const loadSite = async ({ actor, organizationId, branchId }) => {
  const site = await resolveSite({ actor, organizationId, branchId });
  const [branch] = await Branch.aggregate([
    { $match: { _id: toObjectId(site.branchId) } },
    { $project: { name: 1, familyBrand: 1 } },
  ]);
  if (!branch) throw new AppError("branch_not_found", 404);
  return {
    branchId: site.branchId,
    homeName: branch.name || "",
    brand: branch.familyBrand || emptyBrand(),
  };
};

const getBrand = async ({ actor, organizationId, branchId }) => {
  const site = await loadSite({ actor, organizationId, branchId });
  return presentSiteBrand(site);
};

const upsertBrand = async ({
  actor,
  organizationId,
  branchId,
  logo,
  heading,
  items,
  colors,
  primary,
  accent,
  headerText,
  removeLogo,
}) => {
  const site = await loadSite({ actor, organizationId, branchId });
  const dropLogo = truthy(removeLogo);
  const nextKey = parseLogoKey(logo);
  if (dropLogo && nextKey)
    throw new AppError("family_brand_logo_conflict", 400);

  const next = snapshotBrand(site.brand);

  if (dropLogo || nextKey === "") {
    next.logoKey = "";
    next.logoUrl = "";
  } else if (nextKey !== undefined) {
    next.logoKey = nextKey;
    next.logoUrl = "";
  }

  if (heading !== undefined)
    next.heading = cut(heading, MAX_HEADING, false) || DEFAULT_HEADING;
  const parsedItems = parseItems(items);
  if (parsedItems !== undefined) next.items = parsedItems;
  const parsedColors = parseColors(colors, { primary, accent, headerText });
  if (parsedColors) next.colors = { ...next.colors, ...parsedColors };

  await Branch.updateOne(
    { _id: toObjectId(site.branchId) },
    { $set: { familyBrand: next } },
  );

  return presentSiteBrand({
    branchId: site.branchId,
    homeName: site.homeName,
    brand: next,
  });
};

module.exports = {
  getBrand,
  upsertBrand,
  snapshotBrand,
  presentBrand,
  emptyBrand,
  pdfColors,
  DEFAULT_COLORS,
};
