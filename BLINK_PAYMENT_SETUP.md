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

See [`server.js`](./server.js) for the full implementation.

The backend has two jobs: obtain a short-lived Blink access token, then use it to create a payment intent. Only the fields the frontend needs (`element`, `amount`, `currency`) are returned — the full Blink response is never forwarded wholesale.

**Key points:**
- Tokens are short-lived — fetch a fresh one per request, do not cache them
- `payment_type: 'credit-card'` is what tells Blink to return a Stripe-backed `ccElement`
- `address_postcode_required: true` must be set on the `/tokens` call — Stripe's SDK validates address fields on submit
- The `/payment-intent` route is rate-limited and returns user-friendly error messages; raw Blink error bodies are logged server-side only and never sent to the browser
- Static files are served with `dotfiles: 'deny'` — a request to `/.env` returns 403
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

See [`index.js`](./index.js) for the full implementation.

This is where the `ccElement` is fetched, injected into the page, and its embedded scripts are re-executed so Stripe mounts the card iframes.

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
