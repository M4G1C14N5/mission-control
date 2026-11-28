import WebSocket from 'ws';
import axios from 'axios';

const GATEWAY_URL = process.env.VITE_OPENCLAW_GATEWAY_URL || 'http://127.0.0.1:18789';
const API_URL = 'http://localhost:3000/api/agents/state';
const API_SECRET = process.env.INTERNAL_API_SECRET;

if (!API_SECRET) {
  console.error('INTERNAL_API_SECRET is not set. Exiting.');
  process.exit(1);
}

// Simple WebSocket client to listen for events
const ws = new WebSocket(GATEWAY_URL.replace('http', 'ws') + '/events');

ws.on('open', () => {
  console.log('Connected to OpenClaw Gateway');
});

// Updated logic to include activity log storage
ws.on('message', async (data) => {
  try {
    const event = JSON.parse(data.toString());
    
    // Check if it's an agent event (status update or activity log)
    if (event.type === 'AGENT_UPDATE') {
      console.log('Forwarding agent update...');
      // Logic here should also append the message to the recentActivity JSON field in the DB
      // We'll extend our POST payload to include the activity log
      await axios.post(API_URL, {
        ...event.payload,
        log: event.payload.message || 'Event processed'
      }, {
        headers: {
          'Authorization': `Bearer ${API_SECRET}`,
          'Content-Type': 'application/json'
        }
      });
    }
  } catch (err) {
    console.error('Error processing event:', err);
  }
});

ws.on('error', (err) => {
  console.error('WebSocket Error:', err);
});
// TODO: Integrate Coolify Webhook ingestion in scripts/gateway-listener.ts
