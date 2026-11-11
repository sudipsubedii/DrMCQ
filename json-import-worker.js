self.onmessage = event => {
  try {
    const value = JSON.parse(String(event.data || ""));
    self.postMessage({ data: value });
  } catch (error) {
    self.postMessage({ error: error?.message || "The selected question file is not valid JSON." });
  }
};
