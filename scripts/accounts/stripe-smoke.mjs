// Manual test only. Everything except the Stripe sandbox objects disappears on exit.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { env, stdin, stdout } from 'node:process';
import { accountServer } from './server.mjs';
import { testKey } from './stripe.mjs';

if (!testKey(env.STRIPE_SECRET_KEY) || !env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_'))
  throw new Error('Provide a Stripe sandbox key and the local listener signing secret.');
const invite = randomBytes(32).toString('hex');
const host = '127.0.0.1';
const returns = createServer((_, res) =>
  res.end('Return to the Bridge test terminal to check your plan.'),
);
returns.listen(0, host);
await once(returns, 'listening');
const back = 'http://' + host + ':' + returns.address().port;
const server = accountServer(':memory:', invite, {
  env: {
    ...env,
    BILLING_SUCCESS_URL: back,
    BILLING_CANCEL_URL: back,
    BILLING_PORTAL_RETURN_URL: back,
  },
});
const terminal = createInterface({ input: stdin, output: stdout });
try {
  server.listen(9145, host);
  await once(server, 'listening');
  let token = randomBytes(32).toString('base64');
  async function request(path, payload) {
    const response = await globalThis.fetch('http://127.0.0.1:9145/v1/' + path, {
      method: payload ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(path + ' failed: ' + result.error);
    return result;
  }
  await request('account', { email: 'sandbox@example.test', invite });
  token = (await request('devices/enroll', { name: 'Sandbox' })).token;
  const checkout = await request('billing/checkout', { plan: 'starter' });
  stdout.write(
    'Open this private sandbox Checkout URL locally. Use test data only.\n' + checkout.url + '\n',
  );
  let portal = false;
  while (true) {
    if ((await terminal.question('Enter to refresh billing, q to quit: ')) === 'q') break;
    const { plan, status } = await request('billing');
    stdout.write(`Bridge reports ${plan} (${status})\n`);
    if (plan !== 'free' && !portal) {
      const session = await request('billing/portal', {});
      stdout.write('Private sandbox Portal URL\n' + session.url + '\n');
      portal = true;
    }
  }
} finally {
  terminal.close();
  server.close();
  returns.close();
}
