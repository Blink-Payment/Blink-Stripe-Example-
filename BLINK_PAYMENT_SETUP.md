# Blink Payment — ccElement Integration Guide

This guide walks through setting up a credit card payment flow using the Blink Payment API and its Stripe-backed `ccElement`. The `ccElement` is a self-contained HTML fragment returned by the Blink API that renders Stripe card fields and handles payment confirmation.

---

## Overview

The flow has three stages:

1. **Backend** — authenticates with the Blink API, creates a payment intent, and returns the intent data (including `ccElement`) to the frontend
2. **Frontend** — injects the `ccElement` into the page and re-executes its embedded scripts so Stripe mounts the card iframes
3. **Submission** — Blink's `stripe-api.js` (embedded in `ccElement`) handles card tokenisation, customer attachment, and payment confirmation

---

## Prerequisites

- Node.js 18+
- A Blink Payment account with an `api_key` and `secret_key`
- A `return_url` and `notification_url` that Blink can redirect/POST to after payment

---

## Project structure

```
├── server.js       # Express backend
├── index.html      # Payment page shell
├── index.js        # Frontend — fetches intent, injects ccElement
├── .env            # API credentials (never commit this)
└── package.json
```

---

## 1. Install dependencies

```bash
npm init -y
npm install express axios dotenv
```

---

## 2. Environment variables

Create a `.env` file:

```env
BLINK_API_KEY=your_api_key_here
BLINK_SECRET_KEY=your_secret_key_here
CURRENCY=GBP
RETURN_URL=https://yourdomain.com/return
NOTIFICATION_URL=https://yourdomain.com/notification
PORT=3000
```

---

## 3. Backend — `server.js`

The backend has two jobs: obtain a short-lived Blink access token, then use it to create a payment intent. The full intent response (including `ccElement`) is forwarded directly to the frontend.

```js
require('dotenv').config();
const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(express.static('.'));

const BLINK_BASE_URL = 'https://secure.blinkpayment.co.uk';

async function getBlinkAccessToken() {
  const response = await axios.post(`${BLINK_BASE_URL}/api/pay/v1/tokens`, {
    api_key: process.env.BLINK_API_KEY,
    secret_key: process.env.BLINK_SECRET_KEY,
    payment_api_status: true,
    send_blink_receipt: false,
    address_postcode_required: true,
    enable_moto_payments: true
  });
  return response.data;
}

app.post('/payment-intent', async (req, res) => {
  try {
    const { access_token } = await getBlinkAccessToken();

    const response = await axios.post(
      `${BLINK_BASE_URL}/api/pay/v1/intents`,
      {
        transaction_type: 'SALE',
        payment_type: 'credit-card',
        amount: 10.00, // fixed to 10, replace with your logic in live scenario
        currency: process.env.CURRENCY || 'GBP',
        return_url: process.env.RETURN_URL,
        notification_url: process.env.NOTIFICATION_URL,
      },
      {
        headers: { Authorization: `Bearer ${access_token}` },
      }
    );

    res.json(response.data);
  } catch (err) {
    const status = err.response?.status ?? 500;
    const message = err.response?.data ?? err.message;
    res.status(status).json({ error: message });
  }
});

app.get('/', (req, res) => res.sendFile('index.html', { root: '.' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
```

**Key points:**
- Tokens are short-lived — fetch a fresh one per request, do not cache them
- `payment_type: 'credit-card'` is what tells Blink to return a Stripe-backed `ccElement`
- The full `response.data` is forwarded; the frontend extracts `element.ccElement` from it
- card_layout can be omitted from the intent payload as this is specific to Blink's card input fields
- address_postcode_required (/tokens) must always be true as Stripes SDKs validates the address fields when the payment form is submitted
---

## 4. Frontend shell — `index.html`

A minimal page with a container for the payment form. Blink's stylesheet must be loaded here — it provides the `.field`, `.blink-form__group`, and related classes that give the Stripe iframes their dimensions.

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Payment</title>
  <link rel="stylesheet" href="https://secure.blinkpayment.co.uk/assets/css/api.css">
</head>
<body>
  <div id="payment-wrapper">
    <h1>Complete your payment</h1>
    <div id="payment-container">Loading payment form...</div>
    <div id="status"></div>
  </div>
  <script src="index.js"></script>
</body>
</html>
```

---

## 5. Frontend logic — `index.js`

This is where the `ccElement` is fetched and injected.

```js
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
```

---

## 6. Running the app

```bash
node server.js
```

Open `http://localhost:3000`. The form loads with Stripe card fields (Card Number, Expiry Date, CVV), plus Name on Card and Email inputs.

For test payments use Stripe's test card: `4242 4242 4242 4242`, any future expiry, any 3-digit CVV.

---

## How the ccElement works

The `ccElement` string returned by the Blink API contains everything needed to render and process a Stripe card payment:

| Content | Purpose |
|---|---|
| `<script src="jquery.min.js">` | jQuery dependency for subsequent scripts |
| `<script src="inputmask.min.js">` | Input masking for manual card fields |
| `<script src="payment.min.js">` | jQuery payment plugin |
| `<script src="stripe-api.js">` | Defines `initStripe()` and all submission logic |
| `<script src="https://js.stripe.com/v3/" onload="initStripe(...)">` | Loads Stripe.js and immediately calls `initStripe` |
| Hidden inputs | Payment intent ID, client secret, merchant ID, gateway config, Stripe account ID |
| `#card-number-element`, `#card-expiry-element`, `#card-cvc-element` | Empty divs that `initStripe()` mounts Stripe iframes into |
| Customer inputs | Name on Card, Email (address fields vary by account config) |

---

## Payment flow (what happens on submit)

1. User fills in card details and clicks Pay
2. `stripe-api.js` intercepts the form submit
3. `stripe.createPaymentMethod()` tokenises the card via Stripe's iframes
4. The payment method is posted to Blink's `/stripe/attach/customer` endpoint
5. `stripe.confirmCardPayment()` confirms the payment intent client-side
6. On success or failure, `postPayment()` builds a redirect URL to `api_base_url` (Blink's post-transaction endpoint) with the result parameters
7. The browser navigates to your `return_url`
