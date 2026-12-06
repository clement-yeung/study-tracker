(function () {
  "use strict";

  const STORAGE_KEY = "study-tracker:v1";
  const BROWSER_ONLY = "browser-only";

  let storageFailed = false;

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (error) {
      storageFailed = true;
      return null;
    }
  }

  function save(value) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
      storageFailed = false;
    } catch (error) {
      storageFailed = true;
    }
  }

  function status() {
    return {
      mode: BROWSER_ONLY,
      failed: storageFailed
    };
  }

  window.StudyStorage = {
    load,
    save,
    status
  };
})();
