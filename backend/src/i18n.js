'use strict';
// Languages for texts the server writes itself (mails, legal templates).
// The web UI translates everything else with its own language files (frontend/i18n).
// Error messages of the API are English; the web UI maps them to the user's language.

const LANGUAGES = ['de', 'en'];

// Language for texts without a requesting user (warning mails, fallback): FOTOBOX_LANG, otherwise English
function serverLanguage() {
  return pick(process.env.FOTOBOX_LANG, 'en');
}

// Normalize a language wish such as "de-DE" or "en" to a supported language
function pick(wish, fallback = serverLanguage()) {
  const code = String(wish || '').toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.includes(code) ? code : fallback;
}

module.exports = { LANGUAGES, pick, serverLanguage };
