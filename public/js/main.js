    initMap();
    fetchUnifiedData({ force: true });
    
    // The UI refreshes every 15 seconds while each source controls its own
    // in-flight request and cache window.
    setInterval(fetchUnifiedData, UNIFIED_DATA_POLL_INTERVAL_MS);

    // EEW data is intentionally sampled every three seconds.  A faster loop
    // only repeated the same upstream response and made the UI work harder.
    setInterval(fetchEEWData, 3000);
    fetchEEWData();
