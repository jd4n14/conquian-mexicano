if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(error => {
    console.warn('No se pudo preparar el juego sin conexión.', error);
  });
}
