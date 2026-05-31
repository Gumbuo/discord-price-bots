import { Client, GatewayIntentBits } from 'discord.js';
import fetch from 'node-fetch';
import 'dotenv/config';

const GUILD_ID = process.env.GUILD_ID;
const UPDATE_INTERVAL = 5 * 60 * 1000;

// All CoinGecko coins fetched in one batch request (1 call per 5 min — well under free tier limits)
const COINGECKO_IDS = {
  ETH: 'ethereum',
  BNB: 'binancecoin',
  POL: 'polygon-ecosystem-token',
  IMX: 'immutable-x',
};

let cgCache = {};

async function refreshCoinGecko() {
  const ids = Object.values(COINGECKO_IDS).join(',');
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;
  const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  const json = await res.json();
  if (json.status?.error_code) throw new Error('CoinGecko: ' + json.status.error_message);
  cgCache = json;
}

function getCGPrice(coinId) {
  const data = cgCache[coinId];
  if (!data) throw new Error(`CoinGecko: no data for "${coinId}"`);
  return { price: data.usd, change: data.usd_24h_change };
}

async function getDexScreenerPrice(chainId, tokenAddress) {
  const url = `https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`;
  const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  const json = await res.json();
  const pairs = json.pairs;
  if (!pairs || pairs.length === 0) throw new Error('No pairs found');
  const filtered = chainId ? pairs.filter(p => p.chainId === chainId) : pairs;
  const pair = (filtered.length > 0 ? filtered : pairs)
    .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  return { price: parseFloat(pair.priceUsd), change: pair.priceChange?.h24 ?? null };
}

async function getDexScreenerSearch(ticker, preferChain) {
  const url = `https://api.dexscreener.com/latest/dex/search?q=${ticker}`;
  const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  const json = await res.json();
  const pairs = json.pairs;
  if (!pairs || pairs.length === 0) throw new Error('No pairs found in search');
  const filtered = preferChain
    ? pairs.filter(p => p.chainId === preferChain && p.baseToken?.symbol?.toUpperCase() === ticker.toUpperCase())
    : pairs;
  const pool = (filtered.length > 0 ? filtered : pairs.filter(p => p.baseToken?.symbol?.toUpperCase() === ticker.toUpperCase()))
    .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  if (!pool) throw new Error(`No matching pair for ${ticker}`);
  return { price: parseFloat(pool.priceUsd), change: pool.priceChange?.h24 ?? null };
}

function formatPrice(price) {
  if (!price && price !== 0) return '$???';
  if (price >= 1000) return '$' + price.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (price >= 1) return '$' + price.toFixed(2);
  if (price >= 0.01) return '$' + price.toFixed(4);
  return '$' + price.toFixed(6);
}

function formatChange(pct) {
  if (pct == null) return '';
  const arrow = pct >= 0 ? '▲' : '▼';
  return ` ${arrow}${Math.abs(pct).toFixed(1)}%`;
}

function makeClient(token, label, fetchPrice) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  async function updateNickname() {
    try {
      const { price, change } = await fetchPrice();
      const nickname = `${label} ${formatPrice(price)}${formatChange(change)}`;
      const guild = await client.guilds.fetch(GUILD_ID);
      const me = await guild.members.fetchMe();
      await me.setNickname(nickname);
      console.log(`[${label}] Updated: ${nickname}`);
    } catch (err) {
      console.error(`[${label}] Error:`, err.message);
    }
  }

  client.once('ready', () => {
    console.log(`[${label}] Logged in as ${client.user.tag}`);
    updateNickname();
  });

  client.login(token).catch(err => console.error(`[${label}] Login failed:`, err.message));
  return updateNickname;
}

async function main() {
  console.log('Fetching initial prices...');
  await refreshCoinGecko();
  console.log('Price cache ready, starting bots...');

  const updaters = [
    makeClient(process.env.ETH_TOKEN,   'ETH',   () => getCGPrice(COINGECKO_IDS.ETH)),
    makeClient(process.env.BNB_TOKEN,   'BNB',   () => getCGPrice(COINGECKO_IDS.BNB)),
    makeClient(process.env.POL_TOKEN,   'POL',   () => getCGPrice(COINGECKO_IDS.POL)),
    makeClient(process.env.IMX_TOKEN,   'IMX',   () => getCGPrice(COINGECKO_IDS.IMX)),
    makeClient(process.env.GULD_TOKEN,  '$GULD', () => getDexScreenerPrice('ethereum', '0x14d6c649292c5c9790c5196d1a9ea039307947a1')),
    makeClient(process.env.RISE_TOKEN,  'RISE',  () => getDexScreenerSearch('RISE', 'cardano')),
  ];

  setInterval(async () => {
    await refreshCoinGecko();
    for (const fn of updaters) await fn();
  }, UPDATE_INTERVAL);
}

main().catch(console.error);
