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

app.post('/token', async (req, res) => {
  try {
    const tokenData = await getBlinkAccessToken();
    res.json(tokenData);
  } catch (err) {
    const status = err.response?.status ?? 500;
    const message = err.response?.data ?? err.message;
    res.status(status).json({ error: message });
  }
});

app.post('/payment-intent', async (req, res) => {
  try {
    const { access_token } = await getBlinkAccessToken();

    const amount = parseFloat((Math.random() * 23 + 1).toFixed(2));

    const response = await axios.post(
      `${BLINK_BASE_URL}/api/pay/v1/intents`,
      {
        transaction_type: 'SALE',
        payment_type: 'credit-card',
        amount,
        currency: process.env.CURRENCY || 'GBP',
        return_url: process.env.RETURN_URL,
        notification_url: process.env.NOTIFICATION_URL,
        card_layout: "multi-line"
      },
      {
        headers: { Authorization: `Bearer ${access_token}` },
      }
    );

    res.json(response.data);
    console.log(response.data);
    
  } catch (err) {
    const status = err.response?.status ?? 500;
    const message = err.response?.data ?? err.message;
    res.status(status).json({ error: message });
  }
});

app.get('/', (req, res) => res.sendFile('index.html', { root: '.' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
