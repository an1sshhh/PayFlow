const mongoose = require("mongoose");

/**
 * Per-user appearance preferences.
 *
 * Deliberately stores ONLY small identifiers/enums — never raw color values or
 * full theme configs. The frontend maps these identifiers to its predefined
 * theme/color configuration, so the database stays lightweight and the same
 * user gets the same appearance on every device.
 */
const userPreferencesSchema = new mongoose.Schema({
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: "mst_user", required: true, unique: true },
    theme_mode: { type: String, enum: ["light", "dark"], default: "light" },
    // Dark style variant (slate / dim / midnight / oled). Included so the
    // existing Appearance UI's "Dark style" section persists across devices.
    dark_variant: { type: String, enum: ["slate", "dim", "midnight", "oled"], default: "slate" },
    accent_color: { type: String, enum: ["blue", "indigo", "violet", "teal", "emerald", "cyan", "amber", "rose"], default: "blue" },
    // Identifier of a predefined custom accent (custom_1, custom_2, …) — null
    // when a standard accent preset is in use.
    custom_color_id: { type: String, default: null }
}, { timestamps: true });

const UserPreferences = mongoose.model("user_preferences", userPreferencesSchema);

module.exports = UserPreferences;