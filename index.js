// Scripts injected via innerHTML are inert — recreate each one so the browser executes them.
// Sequential loading ensures jQuery is ready before payment.min.js and stripe-api.js run,
// and stripe-api.js is ready before Stripe.js fires onload="initStripe(...)".
async function execScriptsIn(el) {
  for (const old of Array.from(el.querySelectorAll('script'))) {
    await new Promise(resolve => {
      const s = document.createElement('script');
      Array.from(old.attributes).forEach(a => s.setAttribute(a.name, a.value));
      s.textContent = old.textContent;
      if (s.src) {
        s.addEventListener('load', resolve);
        s.addEventListener('error', resolve);
      }
      old.replaceWith(s);
      if (!s.src) resolve();
    });
  }
}

(async () => {
  const container = document.getElementById('payment-container');
  const status = document.getElementById('status');

  try {
    const res = await fetch('/payment-intent', { method: 'POST' });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error?.message || `Request failed: ${res.status}`);
    }

    const data = await res.json();
    const ccElement = data?.element?.ccElement;
    if (!ccElement) throw new Error('No ccElement returned from Blink API');

    // ccElement already contains the card field divs and the Stripe scripts
    // (stripe-api.js + Stripe.js with onload="initStripe(...)").
    // We just need to inject it and re-run its scripts.
    const form = document.createElement('form');
    form.id = 'payment';
    form.innerHTML = ccElement;

    // postPayment() in stripe-api.js always reads these fields — add them if ccElement omits them.
    if (!form.querySelector('input[name=customer_address]')) {
      form.insertAdjacentHTML('beforeend', '<input type="hidden" name="customer_address" value="">');
    }
    if (!form.querySelector('input[name=customer_postcode]')) {
      form.insertAdjacentHTML('beforeend', '<input type="hidden" name="customer_postcode" value="">');
    }

    form.insertAdjacentHTML('beforeend', '<button type="submit">Pay</button>');

    container.innerHTML = '';
    container.appendChild(form);

    // Re-execute the scripts from ccElement so Stripe.js mounts its iframes
    // into the #card-number-element, #card-expiry-element, #card-cvc-element divs.
    await execScriptsIn(form);

    status.textContent = `Amount: £${data.amount.toFixed(2)} ${data.currency}`;
  } catch (err) {
    container.innerHTML = '';
    status.className = 'error';
    status.textContent = `Error: ${err.message}`;
    console.error(err);
  }
})();
