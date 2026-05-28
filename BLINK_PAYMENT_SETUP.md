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
        amount: 10.00,                          // replace with your amount logic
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
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #f5f5f5;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
    }
    #payment-wrapper {
      background: #fff;
      border-radius: 12px;
      box-shadow: 0 4px 24px rgba(0,0,0,0.1);
      padding: 32px;
      width: 100%;
      max-width: 480px;
    }
    #payment-container { min-height: 120px; }
    #status { margin-top: 16px; font-size: 0.85rem; color: #888; }
    #status.error { color: #e53e3e; }
  </style>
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

This is where the `ccElement` is fetched and injected. There are several non-obvious requirements explained in detail below.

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

    const form = document.createElement('form');
    form.id = 'payment';
    form.innerHTML = ccElement;

    // postPayment() in stripe-api.js always reads these fields.
    // Add them as hidden inputs if the ccElement omits them.
    if (!form.querySelector('input[name=customer_address]')) {
      form.insertAdjacentHTML('beforeend', '<input type="hidden" name="customer_address" value="">');
    }
    if (!form.querySelector('input[name=customer_postcode]')) {
      form.insertAdjacentHTML('beforeend', '<input type="hidden" name="customer_postcode" value="">');
    }

    form.insertAdjacentHTML('beforeend', '<button type="submit">Pay</button>');

    container.innerHTML = '';
    container.appendChild(form);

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

## Critical implementation notes

### 1. `innerHTML` does not execute scripts

Setting `element.innerHTML = ccElement` parses the HTML but the browser treats every `<script>` tag inside it as inert. None of the Blink or Stripe scripts will run. Use `execScriptsIn()` to recreate each script element via `document.createElement('script')` — dynamically created scripts do execute.

### 2. Scripts must load sequentially

`payment.min.js` and `stripe-api.js` both depend on jQuery (`$`). Stripe.js calls `initStripe()` which is defined by `stripe-api.js`. If all scripts are injected simultaneously they race, and you will get:

```
Uncaught TypeError: Cannot set properties of undefined (setting 'payment')
Uncaught ReferenceError: $ is not defined
Uncaught ReferenceError: initStripe is not defined
```

`execScriptsIn` uses a `for...of` loop with `await` on each script's `load` event, enforcing this order:

```
jQuery → payment.min.js → stripe-api.js → Stripe.js → initStripe()
```

### 3. Use `addEventListener`, not `onload` property assignment

The Stripe.js script tag has `onload="initStripe(...)"` as an HTML attribute. If you write:

```js
s.onload = resolve; // WRONG — this replaces the onload attribute handler
```

`initStripe` is silently replaced by your `resolve` callback and is never called. Stripe.js loads, your promise resolves, but no card iframes mount. Use:

```js
s.addEventListener('load', resolve); // CORRECT — adds alongside the existing handler
```

### 4. Do not add card field divs manually

`ccElement` already contains `#card-number-element`, `#card-expiry-element`, and `#card-cvc-element`. Adding them again creates duplicate IDs, which is invalid HTML. Only add them if you have confirmed through inspection that your ccElement does not include them.

### 5. Do not load Blink's hosted-fields SDK

`hostedfields.min.js` and `custom.js` are for Blink's own hosted-field integration path. The `ccElement` Stripe path does not use them. Loading them alongside a Stripe ccElement will cause conflicts.

### 6. Guard against missing address fields

The standard `ccElement` payload includes Street Address and Postcode as visible inputs:

```html
<label class="blink-form__label field-label" for="customer_address">Street Address</label>
<div class="mb-4 blink-form__group fieldgroup-container">
  <div class="blink-form__group-child fieldgroup-child--width-8">
    <input type="text" class="blink-form__input--customer-address" name="customer_address" value="">
  </div>
  <div class="blink-form__group-child fieldgroup-child--width-4">
    <input type="text" class="blink-form__input--customer-postcode" name="customer_postcode" value="" placeholder="Postcode">
  </div>
</div>
```

However, `stripe-api.js`'s `postPayment()` unconditionally calls `document.querySelector('input[name=customer_address]').value`. If your Blink account configuration returns a `ccElement` that omits these fields, `querySelector` returns null and `.value` throws. Inject the full visible field group as a fallback — not as hidden inputs, so the user can fill them in:

```js
if (!form.querySelector('input[name=customer_address]')) {
  form.insertAdjacentHTML('beforeend', `
    <label class="blink-form__label field-label" for="customer_address">Street Address</label>
    <div class="mb-4 blink-form__group fieldgroup-container">
      <div class="blink-form__group-child fieldgroup-child--width-8">
        <input type="text" class="blink-form__input--customer-address" name="customer_address" value="">
      </div>
      <div class="blink-form__group-child fieldgroup-child--width-4">
        <input type="text" class="blink-form__input--customer-postcode" name="customer_postcode" value="" placeholder="Postcode">
      </div>
    </div>
  `);
}
```

---

## Payment flow (what happens on submit)

1. User fills in card details and clicks Pay
2. `stripe-api.js` intercepts the form submit
3. `stripe.createPaymentMethod()` tokenises the card via Stripe's iframes
4. The payment method is posted to Blink's `/stripe/attach/customer` endpoint
5. `stripe.confirmCardPayment()` confirms the payment intent client-side
6. On success or failure, `postPayment()` builds a redirect URL to `api_base_url` (Blink's post-transaction endpoint) with the result parameters
7. The browser navigates to your `return_url`

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Card fields don't appear | Scripts not executing | Ensure `execScriptsIn` is called after form is appended to DOM |
| `$ is not defined` | Scripts loading in parallel | `execScriptsIn` must `await` each script load in sequence |
| `initStripe is not defined` | `stripe-api.js` not yet loaded when Stripe.js fires | Sequential loading — same fix as above |
| Card iframes mount but invisible | `ccElement` CSS not loaded | Add `<link rel="stylesheet" href="https://secure.blinkpayment.co.uk/assets/css/api.css">` to `<head>` |
| `Cannot read properties of null (reading 'value')` on submit | `customer_address` or `customer_postcode` missing from ccElement | Add hidden fallback inputs as shown in section 5 above |
| 400 from `api.stripe.com/confirm` | Payment intent already confirmed or payment method invalid | Check that card details are complete and that `attachCustomerToPaymentMethod` is not confirming the intent before `confirmCardPayment` runs |
