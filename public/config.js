/**
 * Site settings. The deploy workflow (.github/workflows/deploy.yml) fills in the
 * two placeholders from the repository's settings, so nothing here needs editing:
 *   FIREBASE_WEB_CONFIG  the web app config from Firebase console → Project settings
 *   HWH_DOMAIN           the email domain allowed to sign in, e.g. hwh.example
 */
window.HWH_CONFIG = {
  firebase: '__FIREBASE_WEB_CONFIG__',
  domain: '__HWH_DOMAIN__',
  region: 'us-central1'
};
