'use strict';
// Languages for texts the server writes itself (mails, legal templates).
// The web UI translates everything else with its own language files (frontend/i18n).
// Error messages of the API are English; the web UI maps them to the user's language.

const LANGUAGES = ['de', 'en'];

// Starting value of the setting "language": PHOTOBOX_LANG, otherwise English
function envLanguage() {
  return pick(process.env.PHOTOBOX_LANG, 'en');
}

// Language for texts without a requesting user (warning mails, test print, fallback): set in the admin area
function serverLanguage() {
  return pick(require('./settings').get('language'), envLanguage());
}

// Normalize a language wish such as "de-DE" or "en" to a supported language
function pick(wish, fallback) {
  const code = String(wish || '').toLowerCase().split(/[-_]/)[0];
  if (LANGUAGES.includes(code)) return code;
  return fallback === undefined ? serverLanguage() : fallback;
}

module.exports = { LANGUAGES, pick, envLanguage, serverLanguage };
