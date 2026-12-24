require('dotenv').config();
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const express = require('express');
const { deflateRawSync, inflateRawSync, gunzipSync } = require('node:zlib');
const ticketArchive = require('./ticket-archive');
const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  embedLength,
  ModalBuilder,
  LabelBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  RoleSelectMenuBuilder,
  MentionableSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  FileUploadBuilder,
  RadioGroupBuilder,
  CheckboxGroupBuilder,
  CheckboxBuilder,
  ChannelType,
  PermissionFlagsBits
} = require('discord.js');

const nativeModalTypes = new Set([
  'text', 'textarea', 'select', 'multi-select', 'radio', 'checkbox', 'checkbox-group', 'user-select', 'role-select',
  'mentionable-select', 'channel-select', 'file', 'image', 'static'
]);

function normalizeModalFields(fields) {
  return (Array.isArray(fields) ? fields : []).map((field, index) => {
    const savedType = String(field?.type || 'text');
    return {
      ...field,
      id: String(field?.id || `legacy${index}`),
      type: nativeModalTypes.has(savedType) ? savedType : 'text',
      config: field?.config && typeof field.config === 'object' ? field.config : {}
    };
  });
}

function cleanModalOptions(field, limit = 25) {
  const raw = Array.isArray(field?.config?.options) ? field.config.options : [];
  const seen = new Set();
  return raw.slice(0, limit).map(option => {
    const label = String(typeof option === 'string' ? option : option?.label || '').trim().slice(0, 100);
    const value = String(typeof option === 'string' ? option : option?.value || label).trim().slice(0, 100);
    return { label, value: value || label };
  }).filter(option => {
    if (!option.label || !option.value || seen.has(option.value)) return false;
    seen.add(option.value);
    return true;
  });
}

function cleanFileTypes(field) {
  const raw = Array.isArray(field?.config?.file_types) ? field.config.file_types : [];
  return [...new Set(raw.map(value => String(value).trim().toLowerCase())
    .filter(value => ['image', 'video', 'audio'].includes(value) || /^\.[a-z0-9]{1,10}$/.test(value)))].slice(0, 10);
}

function addPanelModalField(modal, field, index) {
  const type = String(field?.type || 'text');
  const componentType = type === 'image' ? 'file' : type;
  const config = field?.config || {};
  const customId = `f${index}`;
  const labelText = String(field?.label || `Question ${index + 1}`).slice(0, 45);
  const helpText = String(field?.help_text || '').slice(0, 100);
  const placeholder = String(field?.placeholder || '').slice(0, 150);
  const required = field?.required !== false;

  if (type === 'static') {
    const content = String(config.default || helpText || labelText || ' ').slice(0, 4000);
    modal.addTextDisplayComponents(new TextDisplayBuilder().setContent(content || ' '));
    return;
  }

  const label = new LabelBuilder().setLabel(labelText);
  if (helpText) label.setDescription(helpText);

  if (type === 'text' || type === 'textarea') {
    const maximum = Math.max(1, Math.min(4000, Number(config.max_length || 1000)));
    const minimum = Math.max(0, Math.min(maximum, Number(config.min_length || 0)));
    const input = new TextInputBuilder()
      .setCustomId(customId)
      .setStyle(type === 'textarea' ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(required)
      .setMinLength(minimum)
      .setMaxLength(maximum);
    if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
    const defaultValue = String(config.default || '').slice(0, maximum);
    if (defaultValue) input.setValue(defaultValue);
    label.setTextInputComponent(input);
  } else if (type === 'select' || type === 'multi-select') {
    const options = cleanModalOptions(field, 25);
    const max = type === 'select' ? 1 : Math.max(1, Math.min(options.length || 1, 25, Number(config.max_values || 5)));
    const min = required ? 1 : Math.max(0, Math.min(max, Number(config.min_values || 0)));
    const input = new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setRequired(required)
      .setMinValues(min)
      .setMaxValues(max)
      .addOptions(options);
    if (placeholder) input.setPlaceholder(placeholder);
    label.setStringSelectMenuComponent(input);
  } else if (type === 'radio') {
    const input = new RadioGroupBuilder()
      .setCustomId(customId)
      .setRequired(required)
      .addOptions(cleanModalOptions(field, 10));
    label.setRadioGroupComponent(input);
  } else if (type === 'checkbox-group') {
    const options = cleanModalOptions(field, 10);
    const max = Math.max(1, Math.min(options.length || 1, 10, Number(config.max_values || options.length || 1)));
    const requestedMin = Math.max(0, Math.min(max, Number(config.min_values || 0)));
    const min = required ? Math.max(1, requestedMin) : requestedMin;
    const input = new CheckboxGroupBuilder()
      .setCustomId(customId)
      .setRequired(required)
      .setMinValues(min)
      .setMaxValues(max)
      .addOptions(options);
    label.setCheckboxGroupComponent(input);
  } else if (type === 'checkbox') {
    label.setCheckboxComponent(new CheckboxBuilder().setCustomId(customId));
  } else if (componentType === 'file') {
    const max = Math.max(1, Math.min(10, Number(config.max_files || 3)));
    const requestedMin = Math.max(0, Math.min(max, Number(config.min_files || 0)));
    const min = required ? Math.max(1, requestedMin) : requestedMin;
    const input = new FileUploadBuilder()
      .setCustomId(customId)
      .setRequired(required)
      .setMinValues(min)
      .setMaxValues(max);
    const fileTypes = type === 'image' ? ['image'] : cleanFileTypes(field);
    if (fileTypes.length) input.setFileTypes(...fileTypes);
    label.setFileUploadComponent(input);
  } else {
    const max = Math.max(1, Math.min(25, Number(config.max_values || 5)));
    const min = required ? 1 : Math.max(0, Math.min(max, Number(config.min_values || 0)));
    const builders = {
      'user-select': UserSelectMenuBuilder,
      'role-select': RoleSelectMenuBuilder,
      'mentionable-select': MentionableSelectMenuBuilder,
      'channel-select': ChannelSelectMenuBuilder
    };
    const Builder = builders[type];
    const input = new Builder()
      .setCustomId(customId)
      .setRequired(required)
      .setMinValues(min)
      .setMaxValues(max);
    if (placeholder) input.setPlaceholder(placeholder);
    if (type === 'user-select') label.setUserSelectMenuComponent(input);
    if (type === 'role-select') label.setRoleSelectMenuComponent(input);
    if (type === 'mentionable-select') label.setMentionableSelectMenuComponent(input);
    if (type === 'channel-select') label.setChannelSelectMenuComponent(input);
  }

  modal.addLabelComponents(label);
}

function modalFieldAnswer(interaction, field, index) {
  const type = String(field?.type || 'text');
  const customId = `f${index}`;
  const values = collection => collection ? [...collection.values()] : [];
  let answer = '';
  try {
    if (type === 'static') return null;
    if (type === 'text' || type === 'textarea') answer = interaction.fields.getTextInputValue(customId);
    else if (type === 'select' || type === 'multi-select') answer = interaction.fields.getStringSelectValues(customId).join(', ');
    else if (type === 'radio') answer = interaction.fields.getRadioGroup(customId) || '';
    else if (type === 'checkbox-group') answer = interaction.fields.getCheckboxGroup(customId).join(', ');
    else if (type === 'checkbox') answer = interaction.fields.getCheckbox(customId) ? 'Yes' : 'No';
    else if (type === 'user-select') answer = values(interaction.fields.getSelectedUsers(customId)).map(user => `<@${user.id}>`).join(', ');
    else if (type === 'role-select') answer = values(interaction.fields.getSelectedRoles(customId)).map(role => `<@&${role.id}>`).join(', ');
    else if (type === 'channel-select') answer = values(interaction.fields.getSelectedChannels(customId)).map(channel => `<#${channel.id}>`).join(', ');
    else if (type === 'mentionable-select') {
      const selected = interaction.fields.getSelectedMentionables(customId);
      const users = values(selected?.users).map(user => `<@${user.id}>`);
      const roles = values(selected?.roles).map(role => `<@&${role.id}>`);
      answer = [...users, ...roles].join(', ');
    } else if (type === 'file' || type === 'image') {
      answer = values(interaction.fields.getUploadedFiles(customId)).map(file => file.name).join(', ');
    }
  } catch (error) {
    console.error(`Could not read modal field ${customId}:`, error.message);
  }
  return { label: String(field?.label || `Question ${index + 1}`).slice(0, 45), answer: String(answer || 'No response').slice(0, 3500) };
}

function modalUploadedFiles(interaction, fields) {
  const uploads = [];
  fields.forEach((field, index) => {
    if (!['file', 'image'].includes(String(field?.type || ''))) return;
    try {
      const collection = interaction.fields.getUploadedFiles(`f${index}`);
      for (const file of collection?.values?.() || []) {
        uploads.push({ attachment: file.url, name: String(file.name || 'upload').replace(/[\r\n]/g, '_').slice(0, 100) });
      }
    } catch (error) {
      console.error(`Could not read uploaded file field f${index}:`, error.message);
    }
  });
  return uploads;
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  next();
});
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

const token = process.env.DISCORD_TOKEN;
const apiKey = process.env.API_KEY;
const websiteApi = (process.env.WEBSITE_API_URL || '').trim();
const discordClientId = process.env.DISCORD_CLIENT_ID;
const discordClientSecret = process.env.DISCORD_CLIENT_SECRET;
const discordRedirectUri =
  process.env.DISCORD_REDIRECT_URI ||
  'https://dibiaa.free.nf/discord-callback.php';

const ticketCategoryId = (process.env.TICKET_CATEGORY_ID || '').trim();
const supportRoleId = (process.env.SUPPORT_ROLE_ID || '').trim();

const requiredEnvironment = ['DISCORD_TOKEN', 'API_KEY', 'DISCORD_CLIENT_ID',
  'DISCORD_CLIENT_SECRET', 'DISCORD_REDIRECT_URI'];
const missingEnvironment = requiredEnvironment.filter(name => !String(process.env[name] || '').trim());
if (missingEnvironment.length) {
  console.error('Missing required environment variables: ' + missingEnvironment.join(', '));
  process.exit(1);
}
if (!/^https:\/\//i.test(discordRedirectUri)) {
  console.error('DISCORD_REDIRECT_URI must use HTTPS.');
  process.exit(1);
}


// InfinityFree's free-hosting browser challenge blocks non-browser API requests.
// Keep panel data in memory when the website asks the bot to publish a panel.
const panelCache = new Map();
const ticketCooldowns = new Map();
const recentEvents = [];
function recordEvent(action, guildId, actorId = '', actorName = 'Discord', entityType = 'discord', entityId = '', details = {}) {
  recentEvents.unshift({ event_id: crypto.randomUUID(), guild_id: String(guildId || ''), actor_id: String(actorId || ''), actor_name: String(actorName || 'Discord'), action, entity_type: entityType, entity_id: String(entityId || ''), details, created_at: new Date().toISOString() });
  if (recentEvents.length > 5000) recentEvents.length = 5000;
  if (['ticket_created','ticket_claimed','ticket_unclaimed','ticket_closed'].includes(action)) void dispatchMessageAutomations(action, String(guildId || ''), String(actorId || ''), String(actorName || 'Discord'), String(entityId || ''), details);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.Channel]
});
client.on('guildMemberAdd', member => {
  recordEvent('member_join', member.guild.id, member.id, member.user?.username || member.displayName, 'member', member.id, { channel_name: '', panel_title: '' });
});
client.on('guildMemberRemove', member => {
  recordEvent('member_leave', member.guild.id, member.id, member.user?.username || member.displayName, 'member', member.id);
});
client.on('guildMemberUpdate', (oldMember, newMember) => {
  const oldRoles = new Set(oldMember.roles.cache.keys());
  const newRoles = new Set(newMember.roles.cache.keys());
  for (const roleId of newRoles) if (!oldRoles.has(roleId)) {
    recordEvent('member_role_add', newMember.guild.id, newMember.id, newMember.user?.username || newMember.displayName, 'member', newMember.id, { role_id: roleId });
  }
  for (const roleId of oldRoles) if (!newRoles.has(roleId)) {
    recordEvent('member_role_remove', newMember.guild.id, newMember.id, newMember.user?.username || newMember.displayName, 'member', newMember.id, { role_id: roleId });
  }
});
const discordUsernameCache = new Map();
async function discordUsernameFor(userId, fallback = '') {
  const id = String(userId || '');
  if (!/^\d{15,22}$/.test(id)) return String(fallback || '');
  if (!discordUsernameCache.has(id)) {
    discordUsernameCache.set(id, client.users.fetch(id).then(user => user.username).catch(() => String(fallback || '')));
  }
  return (await discordUsernameCache.get(id)) || String(fallback || '');
}
async function normalizeTicketActorNames(record) {
  const claimedId = String(record.claimed_by || '');
  const closeId = String(record.close_by || '');
  const claimed = await discordUsernameFor(claimedId, record.claimed_by_name);
  const closed = claimedId && claimedId === closeId
    ? claimed
    : await discordUsernameFor(closeId, record.close_by_name);
  record.claimed_by_name = claimed;
  record.close_by_name = closed;
  const channelName = String(record.ticket_channel_name || '');
  if (!Number(record.ticket_number) && /(?:^|[-#])(\d+)$/.test(channelName)) record.ticket_number = Number(channelName.match(/(?:^|[-#])(\d+)$/)[1]);
  return record;
}

function authorized(req) {
  return Boolean(apiKey && req.get('X-API-Key') === apiKey);
}

function looksLikeSecurityChallenge(body) {
  const text = String(body || '').toLowerCase();
  return text.includes('/aes.js') ||
    text.includes('this site requires javascript') ||
    text.includes('__test');
}

async function saveToWebsite(data) {
  if (!websiteApi) throw new Error('WEBSITE_API_URL missing');
  if (!apiKey) throw new Error('API_KEY missing');

  const response = await fetch(websiteApi, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-API-Key': apiKey
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(25000)
  });

  const body = await response.text();
  let result = {};
  try {
    result = JSON.parse(body);
  } catch {
    // A security challenge is HTML, not a JSON API response.
  }

  if (looksLikeSecurityChallenge(body)) {
    throw new Error(
      'InfinityFree security challenge blocked the Render API request. ' +
      'The request returned /aes.js HTML instead of JSON.'
    );
  }

  if (!response.ok || !result.ok) {
    throw new Error(
      `Website API failed (HTTP ${response.status}): ` +
      `${result.error || body.slice(0, 180) || 'Empty response'}`
    );
  }
  return result;
}

function websiteTranscriptUrl(ticketId, guildId) {
  if (!ticketId || !/^\d{15,22}$/.test(String(guildId || ''))) return '';
  const root = websiteApi.replace(/\/api\/bot\.php\/?(?:\?.*)?$/i, '').replace(/\/$/, '');
  if (root === websiteApi || !/^https:\/\//i.test(root)) return '';
  return `${root}/transcript-view.php?id=${encodeURIComponent(ticketId)}&guild_id=${encodeURIComponent(guildId)}`;
}

app.get('/', (req, res) => {
  res.json({
    ok: true,
    service: 'Dibiaa Hub Discord Bot',
    botReady: client.isReady(),
    cachedPanels: panelCache.size
  });
});

app.get('/events', (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildIds = String(req.query.guild_ids || '').split(',').filter(id => /^\d{15,22}$/.test(id));
  const events = guildIds.length ? recentEvents.filter(ev => guildIds.includes(ev.guild_id)) : [];
  return res.json({ ok: true, events: events.slice(0, 300) });
});

// Google Apps Script traffic is relayed through Render because some shared PHP
// hosts cannot resolve external Google domains from server-side requests.
app.post('/integrations/google-sheets', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  const endpoint = typeof req.body?.endpoint_url === 'string' ? req.body.endpoint_url.trim() : '';
  const sharedSecret = typeof req.body?.shared_secret === 'string' ? req.body.shared_secret : '';
  const payload = req.body?.payload;
  let endpointUrl;
  try {
    endpointUrl = new URL(endpoint);
  } catch {
    return res.status(400).json({ ok: false, error: 'Use a valid Google Apps Script web app URL ending in /exec.' });
  }
  if (endpointUrl.protocol !== 'https:' || endpointUrl.hostname !== 'script.google.com' ||
      endpointUrl.port || endpointUrl.username || endpointUrl.password || endpointUrl.hash ||
      !/^\/macros\/s\/[^/]+\/exec\/?$/.test(endpointUrl.pathname)) {
    return res.status(400).json({ ok: false, error: 'Use a valid Google Apps Script web app URL ending in /exec.' });
  }
  if (sharedSecret.length < 16 || sharedSecret.length > 255 || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ ok: false, error: 'The shared secret or event payload is invalid.' });
  }

  try {
    const response = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ ...payload, secret: sharedSecret }),
      redirect: 'follow',
      signal: AbortSignal.timeout(30000)
    });
    const responseBody = await response.text();
    let result;
    try {
      result = JSON.parse(responseBody);
    } catch {
      result = null;
    }
    if (!response.ok) {
      const detail = String(result?.error || result?.message || `Google Apps Script returned HTTP ${response.status}. Check the web app deployment.`).slice(0, 220);
      return res.status(502).json({ ok: false, error: detail });
    }
    if (!result || typeof result !== 'object') {
      return res.status(502).json({ ok: false, error: 'Google Apps Script did not return JSON. Check the deployed /exec URL.' });
    }
    if (result.ok === false) {
      const message = String(result.error || result.message || 'Google Apps Script rejected the request.').slice(0, 220);
      return res.status(502).json({ ok: false, error: message });
    }
    return res.json({ ok: true });
  } catch (error) {
    const message = String(error?.cause?.code || error?.message || 'Network request failed');
    console.error('Google Sheets relay request failed:', message);
    return res.status(502).json({ ok: false, error: `The bot service could not reach Google Apps Script: ${message}`.slice(0, 240) });
  }
});


const hiddenTagBase = 0xE0100;
function encodeHiddenTag(value) {
  return [...String(value)].map(char => String.fromCodePoint(hiddenTagBase + char.charCodeAt(0))).join('');
}
function decodeHiddenTag(value) {
  let decoded = '';
  for (const char of Array.from(String(value || ''))) {
    const cp = char.codePointAt(0) - hiddenTagBase;
    if (cp < 0 || cp > 127) continue;
    decoded += String.fromCharCode(cp);
  }
  return decoded;
}
// Panel configuration stays on the published Discord message so it survives
// Render restarts and remains independent for every panel.
const panelCounterLocks = new Map();
const ticketMetaCache = new Map();
function compactPanelData(panel) {
  const fields = Array.isArray(panel.form_fields) ? panel.form_fields.map(field => {
    const cfg = { ...(field.config || {}) };
    for (const [key, value] of Object.entries({ options: [], min: null, max: null, step: 1, min_length: 0,
      max_length: 1000, min_date: '', max_date: '', default: '', multiple: false, accept: '',
      max_size_mb: 5, min_rating: 1, max_rating: 5 })) {
      if (JSON.stringify(cfg[key]) === JSON.stringify(value)) delete cfg[key];
    }
    return [String(field.id || ''), String(field.type || 'text'), String(field.label || ''),
      String(field.help_text || ''), String(field.placeholder || ''), field.required === false ? 0 : 1, cfg];
  }) : [];
  const data = {
    v: 2, i: String(panel.id || ''), g: String(panel.guild_id || ''), o: String(panel.owner_discord_id || ''),
    f: fields, s: panel.settings || {}, n: Math.max(0, Number(panel.ticket_sequence || 0))
  };
  if (!fields.length) data.q = Array.isArray(panel.questions) ? panel.questions : [];
  return data;
}
function encodePanelBytes(panel) {
  return deflateRawSync(Buffer.from(JSON.stringify(compactPanelData(panel))), { level: 9 });
}
function encodePanelData(panel) {
  const bytes = encodePanelBytes(panel);
  return [...bytes].map(byte => String.fromCodePoint(0xFE00 + (byte >> 4), 0xFE00 + (byte & 15))).join('');
}
const hiddenPanelDescriptionMarker = '\u2063\u2063';
function visiblePanelDescription(description) {
  const text = String(description || '');
  const markerAt = text.lastIndexOf(hiddenPanelDescriptionMarker);
  if (markerAt < 0) return text;
  const hidden = [...text.slice(markerAt + hiddenPanelDescriptionMarker.length)];
  if (!hidden.length || hidden.some(char => char.codePointAt(0) < 0xFE00 || char.codePointAt(0) > 0xFE0F)) return text;
  return text.slice(0, markerAt);
}
function hydratePanelData(stored, embed = null) {
  if (!stored || typeof stored !== 'object') return null;
  if (stored?.v === 2) {
    const fields = Array.isArray(stored.f) ? stored.f.map(row => ({
      id: row[0], type: row[1], label: row[2], help_text: row[3], placeholder: row[4],
      required: row[5] !== 0, config: row[6] || {}
    })) : [];
    stored = {
      id: stored.i, guild_id: stored.g, owner_discord_id: stored.o,
      form_fields: fields, settings: stored.s || {}, ticket_sequence: stored.n || 0,
      questions: Array.isArray(stored.q) ? stored.q : []
    };
  }
  if (embed) {
    stored.title = stored.title || embed.title || 'Support Ticket';
    stored.description = stored.description || visiblePanelDescription(embed.description || '');
  }
  if (!Array.isArray(stored.questions) || !stored.questions.length) {
    stored.questions = (stored.form_fields || []).filter(field => field.type !== 'static')
      .slice(0, 5).map(field => String(field.label || 'Question'));
  }
  return stored;
}
function isPanelConfigAttachment(attachment) {
  return /^(?:SPOILER_)?dh-panel-config-\d+\.bin$/i.test(String(attachment?.name || ''));
}
function panelStorage(panel) {
  const visibleDescription = String(panel.description || '');
  const title = String(panel.title || '');
  const prefix = 'Dibiaa Hub • Ticket Panel • ';
  const encoded = encodePanelData(panel);
  const footer = prefix + encoded;
  if (footer.length <= 2048 && visibleDescription.length <= 4096 && title.length + footer.length + visibleDescription.length <= 6000) {
    return { footer, description: visibleDescription, file: null };
  }
  if (footer.length > 2048) {
    const footerDataLength = Math.floor((2048 - prefix.length) / 2) * 2;
    const footerPart = encoded.slice(0, footerDataLength);
    const descriptionPart = encoded.slice(footerDataLength);
    const combinedDescription = visibleDescription + hiddenPanelDescriptionMarker + descriptionPart;
    const splitFooter = prefix + footerPart;
    if (descriptionPart.length > 0 && combinedDescription.length <= 4096 && title.length + splitFooter.length + combinedDescription.length <= 6000) {
      return { footer: splitFooter, description: combinedDescription, file: null };
    }
  }
  const bytes = encodePanelBytes(panel);
  const panelId = String(panel.id || '').replace(/[^0-9]/g, '') || 'unknown';
  return {
    footer: `Dibiaa Hub • Ticket Panel • Config attached • ${panelId}`,
    description: visibleDescription,
    file: new AttachmentBuilder(bytes, { name: `SPOILER_dh-panel-config-${panelId}.bin`, description: 'Ticket panel form configuration' })
  };
}
function panelFooter(panel) {
  return panelStorage(panel).footer;
}
function panelAttachmentEditOptions(message, storage) {
  const attachments = [...(message?.attachments?.values?.() || [])]
    .filter(attachment => !isPanelConfigAttachment(attachment))
    .map(attachment => ({ id: attachment.id }));
  return { attachments, files: storage.file ? [storage.file] : [] };
}
async function decodePanelMessage(message) {
  if (!message) return null;
  const embed = message.embeds?.[0] || null;
  const footerPanel = hydratePanelData(decodePanelFooter(embed?.footer?.text || ''), embed);
  if (footerPanel) return footerPanel;
  const description = String(embed?.description || '');
  const markerAt = description.lastIndexOf(hiddenPanelDescriptionMarker);
  if (markerAt >= 0) {
    const descriptionPart = description.slice(markerAt + hiddenPanelDescriptionMarker.length);
    const footerPart = Array.from(String(embed?.footer?.text || ''))
      .filter(char => char.codePointAt(0) >= 0xFE00 && char.codePointAt(0) <= 0xFE0F).join('');
    const splitPanel = decodePanelPayload(footerPart + descriptionPart);
    if (splitPanel) return hydratePanelData(splitPanel, embed);
  }
  const attachment = [...(message.attachments?.values?.() || [])].find(isPanelConfigAttachment);
  if (!attachment?.url) return null;
  try {
    const response = await fetch(attachment.url);
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return hydratePanelData(JSON.parse(inflateRawSync(bytes).toString('utf8')), embed);
  } catch (error) {
    console.warn('Panel configuration attachment could not be read:', error.message);
    return null;
  }
}
function decodePanelPayload(encoded) {
  const nibbleValues = Array.from(String(encoded || ''), char => char.codePointAt(0) - 0xFE00);
  if (nibbleValues.length < 2 || nibbleValues.length % 2 !== 0 || nibbleValues.some(value => value < 0 || value > 15)) return null;
  try {
    const bytes = Buffer.alloc(nibbleValues.length / 2);
    for (let i = 0; i < nibbleValues.length; i += 2) bytes[i / 2] = (nibbleValues[i] << 4) | nibbleValues[i + 1];
    return hydratePanelData(JSON.parse(inflateRawSync(bytes).toString('utf8')));
  } catch { return null; }
}
function decodePanelFooter(footer) {
  const nibbleValues = [...String(footer || '')].map(char => char.codePointAt(0) - 0xFE00).filter(value => value >= 0 && value <= 15);
  if (nibbleValues.length >= 2 && nibbleValues.length % 2 === 0) {
    try {
      const bytes = Buffer.alloc(nibbleValues.length / 2);
      for (let i = 0; i < nibbleValues.length; i += 2) bytes[i / 2] = (nibbleValues[i] << 4) | nibbleValues[i + 1];
      return hydratePanelData(JSON.parse(inflateRawSync(bytes).toString('utf8')));
    } catch {}
  }
  const hidden = decodeHiddenTag(footer || '');
  const legacy = String(footer || '').match(/DH1:([A-Za-z0-9_-]+)/)?.[1];
  const packed = hidden || legacy;
  if (!packed) return null;
  try { return hydratePanelData(JSON.parse(inflateRawSync(Buffer.from(packed, 'base64url')).toString('utf8'))); }
  catch { return null; }
}
async function updatePanelMessage(panel, message) {
  if (!message || !message.embeds?.length) return false;
  const storage = panelStorage(panel);
  const embed = EmbedBuilder.from(message.embeds[0]).setFooter({ text: storage.footer }).setDescription(storage.description || null);
  await message.edit({ embeds: [embed], ...panelAttachmentEditOptions(message, storage) });
  panelCache.set(String(panel.id), panel);
  return true;
}
function panelPrefix(title) {
  const words = String(title || 'ticket').toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, ' ').trim().split(/[\s-]+/).filter(Boolean);
  while (words.length > 1 && ['ticket','tickets','panel','form'].includes(words[words.length - 1])) words.pop();
  return (words.join('-').slice(0, 80).replace(/-+$/g, '') || 'ticket');
}
function supportRoleIds(panel, meta = {}) {
  const raw = [
    ...(Array.isArray(panel?.settings?.support_role_ids) ? panel.settings.support_role_ids : []),
    panel?.settings?.support_role_id,
    ...(Array.isArray(meta.support_role_ids) ? meta.support_role_ids : []),
    meta.support_role_id
  ];
  return [...new Set(raw.map(v => String(v || '').trim()).filter(v => /^\d{15,22}$/.test(v)))];
}
async function allocatePanelTicketNumber(panel, guild, panelMessage) {
  const key = String(panel.id);
  const previous = panelCounterLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const queued = previous.then(() => current);
  panelCounterLocks.set(key, queued);
  await previous.catch(() => {});
  try {
    // Do not derive the number from currently open channels: closed channels are
    // deleted, and each panel must keep its own independent sequence.
    const next = Math.max(0, Number(panel.ticket_sequence || 0)) + 1;
    const prefix = panelPrefix(panel.title);
    const name = `${prefix}-${next}`;
    panel.ticket_sequence = next;
    await updatePanelMessage(panel, panelMessage);
    return { number: next, name };
  } finally {
    release();
    if (panelCounterLocks.get(key) === queued) panelCounterLocks.delete(key);
  }
}
const footerTextLimit = 2048;
function packTicketMeta(meta) {
  const raw = deflateRawSync(Buffer.from(JSON.stringify({ _type: 'dibiaa_ticket', ...meta }), 'utf8'), { level: 9 }).toString('base64url');
  return encodeHiddenTag(raw);
}
// The footer carries IDs and state. Free text (which can be long, especially in Hindi) is
// left out when it does not fit: it can be read back from the visible embeds instead.
function encodeTicketMeta(meta) {
  const packed = packTicketMeta(meta);
  if (packed.length <= footerTextLimit) return packed;
  const withoutProblem = packTicketMeta({ ...meta, problem: '' });
  if (withoutProblem.length <= footerTextLimit) return withoutProblem;
  return packTicketMeta({ ...meta, problem: '', close_reason: '' });
}
function problemFromDescription(description) {
  const match = String(description || '').match(/\*\*[^*\n]*(?:problem|issue)[^*\n]*\*\*\s*\n([\s\S]*?)(?:\n\n\*\*|$)/i);
  return match ? String(match[1] || '').trim().slice(0, 500) : '';
}
/** A transcript-channel summary also carries ticket data; it must never identify a channel as a ticket. */
function metaBelongsToChannel(meta, channel) {
  if (meta.guild_id && String(meta.guild_id) !== String(channel.guildId || channel.guild?.id || '')) return false;
  if (meta.channel_id) return String(meta.channel_id) === String(channel.id);
  return !('ticket_code' in meta);
}
function ticketOwnerMayClose(meta) {
  if (meta.allow_user_close !== undefined) return meta.allow_user_close !== false;
  return panelCache.get(String(meta.panel_id || ''))?.settings?.allow_user_close !== 0;
}
function decodeTicketMeta(footer) {
  const hidden = decodeHiddenTag(footer || '');
  if (!hidden) return null;
  const decoders = [
    () => JSON.parse(Buffer.from(hidden, 'base64url').toString('utf8')),
    () => JSON.parse(inflateRawSync(Buffer.from(hidden, 'base64url')).toString('utf8'))
  ];
  for (const decode of decoders) {
    try {
      const parsed = decode();
      if (parsed?._type === 'dibiaa_ticket') return parsed;
    } catch {}
  }
  return null;
}
function legacyTicketMeta(channel) {
  const topic = String(channel?.topic || '');
  const get = (re) => topic.match(re)?.[1] || '';
  if (!topic.includes('Dibiaa ticket |') && !get(/Owner ID:\s*(\d+)/)) return null;
  return {
    _type: 'dibiaa_ticket', owner_discord_id: get(/Owner ID:\s*(\d+)/),
    user_id: get(/User ID:\s*(\d+)/), user_name: get(/User Name:\s*([^|]+)/).trim(),
    panel_id: get(/Panel:\s*(\d+)/), support_role_ids: get(/Support Role IDs?:\s*([^|]+)/).split(',').map(x=>x.trim()).filter(Boolean),
    transcript_channel_id: get(/Transcript Channel ID:\s*(\d+)/),
    claimed_by: get(/Claimed By:\s*(\d+)/), claimed_name: get(/Claimed Name:\s*([^|]+)/).trim(),
    claim_message_id: get(/Claim Message ID:\s*(\d+)/)
  };
}
function maybeTicketChannel(channel) {
  const topic = String(channel?.topic || '');
  return ticketMetaCache.has(String(channel?.id || '')) || /Ticket #\d+/i.test(topic) || topic.includes('Dibiaa ticket |');
}
async function getTicketMeta(channel, preferredMessage = null) {
  if (!channel) return null;
  const cached = ticketMetaCache.get(String(channel.id));
  if (cached) return cached;
  try {
    if (preferredMessage?.author?.id === client.user?.id && preferredMessage.embeds?.length) {
      for (const embed of preferredMessage.embeds) {
        const meta = decodeTicketMeta(embed.footer?.text);
        if (!meta) continue;
        if (!metaBelongsToChannel(meta, channel)) continue;
        ticketMetaCache.set(String(channel.id), meta);
        return meta;
      }
    }
    const legacy = legacyTicketMeta(channel);
    if (legacy) { ticketMetaCache.set(String(channel.id), legacy); return legacy; }
    // The welcome message is among the first messages, however long the ticket is.
    const scan = messages => {
      for (const message of messages.values()) {
        if (message.author?.id !== client.user?.id || !message.embeds?.length) continue;
        for (const embed of message.embeds) {
          const meta = decodeTicketMeta(embed.footer?.text);
          if (meta && metaBelongsToChannel(meta, channel)) { ticketMetaCache.set(String(channel.id), meta); return meta; }
        }
      }
      return null;
    };
    const fromStart = scan(await channel.messages.fetch({ after: '0', limit: 100 }));
    if (fromStart) return fromStart;
    let before;
    // The button's own welcome message is preferred above. Fall back to history
    // for older buttons and tickets that were created before message references
    // were carried through the confirmation/modal flow.
    for (let page = 0; page < 10; page++) {
      const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
      if (!messages.size) break;
      const found = scan(messages);
      if (found) return found;
      if (messages.size < 100) break;
      before = messages.last()?.id;
      if (!before) break;
    }
  } catch (error) { console.warn('Ticket metadata read failed:', channel.id, error.message); }
  return null;
}
async function setTicketMeta(channel, meta, message = null) {
  ticketMetaCache.set(String(channel.id), meta);
  let target = message;
  if (!target) {
    const messages = await channel.messages.fetch({ after: '0', limit: 100 });
    target = messages.find(m => m.author?.id === client.user?.id && m.embeds?.length && decodeTicketMeta(m.embeds[0].footer?.text));
  }
  if (!target?.embeds?.length) return false;
  const embed = EmbedBuilder.from(target.embeds[0]).setFooter({ text: encodeTicketMeta(meta) });
  await target.edit({ embeds: [embed] });
  return true;
}
async function getPanelMessage(panel, guild) {
  const channelId = String(panel.channel_id || '');
  const messageId = String(panel.message_id || '');
  if (!/^\d{15,22}$/.test(channelId) || !/^\d{15,22}$/.test(messageId)) return null;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return null;
  return channel.messages.fetch(messageId).catch(() => null);
}
// Ticket dashboard endpoint: PHP requests this from the browser-facing website,
// then stores the returned ticket rows in its own MySQL database.
app.get('/tickets/list', async (req, res) => {
  if (!authorized(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  const guildId = String(req.query.guild_id || '');
  const ownerId = String(req.query.owner_discord_id || '');
  if (!/^\d{15,22}$/.test(ownerId)) return res.status(400).json({ ok: false, error: 'Valid owner_discord_id required' });
  if (!/^\d{15,22}$/.test(guildId)) {
    return res.status(400).json({ ok: false, error: 'Valid guild_id required' });
  }
  try {
    const guild = await client.guilds.fetch(guildId);
    const channels = await guild.channels.fetch();
    const tickets = [];
    const includeDetails = String(req.query.details || '') === '1';
    for (const channel of channels.values()) {
      if (!channel || !channel.isTextBased() || !maybeTicketChannel(channel)) continue;
      const meta = await getTicketMeta(channel);
      if (!meta || String(meta.owner_discord_id || '') !== ownerId) continue;
      const userId = String(meta.user_id || '');
      if (!/^\d{15,22}$/.test(userId)) continue;
      let messageDescription = String(meta.description || '');
      let embedTitle = String(meta.panel_title || channel.name || 'Discord Ticket');
      if (includeDetails) {
        try {
          const messages = await channel.messages.fetch({ limit: 25 });
          const botMessage = messages.find(m => m.author.id === client.user.id && m.embeds.length);
          if (botMessage?.embeds?.[0]) {
            const ticketDetails = botMessage.embeds.find(embed => embed.title === 'Ticket Details') || botMessage.embeds[1] || botMessage.embeds[0];
            embedTitle = String(meta.panel_title || botMessage.embeds[0].title || embedTitle);
            messageDescription = ticketDetails.description || messageDescription;
          }
        } catch (err) { console.error('Ticket channel read failed:', channel.id, err.message); }
      }
      let userName = String(meta.user_name || '');
      if (!userName) { try { userName = (await guild.members.fetch(userId)).user.username; } catch {} }
      tickets.push(await normalizeTicketActorNames({
        title: embedTitle, ticket_channel_name: String(channel.name || ''), user_name: userName, owner_discord_id: ownerId,
        description: messageDescription,
        problem: String(meta.problem || problemFromDescription(messageDescription)),
        discord_user_id: userId, discord_channel_id: channel.id, guild_id: guildId,
        panel_id: Number(meta.panel_id || 0), panel_title: String(meta.panel_title || ''),
        ticket_number: Number(meta.ticket_number || 0),
        status: ['open', 'in_progress', 'closed'].includes(String(meta.status || ''))
          ? String(meta.status)
          : (meta.claimed_by ? 'in_progress' : 'open'),
        claimed_by: String(meta.claimed_by || ''),
        claimed_by_name: String(meta.claimed_name || ''),
        close_by: String(meta.close_by || ''), close_by_name: String(meta.close_by_name || ''),
        close_reason: String(meta.close_reason || ''), closed_at: String(meta.closed_at || ''),
        archive_pending: Boolean(meta.archive_pending),
        created_at: channel.createdAt.toISOString().slice(0, 19).replace('T', ' ')
      }));
    }
    return res.json({ ok: true, tickets });
  } catch (error) {
    console.error('Ticket list error:', error.message);
    return res.status(500).json({ ok: false, error: 'Could not load tickets from Discord.' });
  }
});

app.get('/tickets/:channelId/transcript', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.query.guild_id || ''), ownerId = String(req.query.owner_discord_id || ''), channelId = String(req.params.channelId || '');
  if (!/^\d{15,22}$/.test(guildId) || !/^\d{15,22}$/.test(ownerId) || !/^\d{15,22}$/.test(channelId)) return res.status(400).json({ ok:false, error:'Valid guild, owner and channel IDs required' });
  try {
    const guild = await client.guilds.fetch(guildId); const channel = await guild.channels.fetch(channelId);
    const meta = await getTicketMeta(channel);
    if (!channel || !channel.isTextBased() || !meta || String(meta.owner_discord_id || '') !== ownerId) return res.status(404).json({ ok:false, error:'Ticket not found for this owner/server' });
    const { messages: collected, complete } = await ticketArchive.collectMessages(channel, { timeBudgetMs: 12000 });
    const messages = collected.map(m => ticketArchive.serializeMessage(m));
    return res.json({ ok: true, guild_id: guildId, channel_id: channelId, messages, truncated: !complete });
  } catch (error) { console.error('Ticket transcript fetch failed:',error.message); return res.status(502).json({ok:false,error:'Could not fetch ticket transcript'}); }
});

app.get('/tickets/archives', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.query.guild_id || ''), ownerId = String(req.query.owner_discord_id || '');
  const channelIds = String(req.query.channel_ids || '').split(',').map(id => id.trim()).filter(id => /^\d{15,22}$/.test(id)).slice(0, 50);
  if (!/^\d{15,22}$/.test(guildId) || !/^\d{15,22}$/.test(ownerId) || !channelIds.length) {
    return res.status(400).json({ ok: false, error: 'Valid guild, owner and transcript channel IDs are required' });
  }
  try {
    const guild = await client.guilds.fetch(guildId);
    const archives = new Map();
    for (const channelId of [...new Set(channelIds)]) {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) continue;
      let before;
      for (let page = 0; page < 20; page++) {
        const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
        if (!batch?.size) break;
        before = batch.last().id;
        for (const message of batch.values()) {
          if (message.author.id !== client.user.id) continue;
          const file = [...message.attachments.values()].find(a => /ticket-.*-snapshot\.json(?:\.gz)?$/i.test(String(a.name || '')));
          if (!file) continue;
          try {
            const response = await fetch(file.url);
            if (!response.ok) continue;
            const packed = Buffer.from(await response.arrayBuffer());
            const snapshot = JSON.parse((/\.gz$/i.test(file.name) ? gunzipSync(packed) : packed).toString('utf8'));
            if (snapshot?.action !== 'ticket_snapshot' || String(snapshot.owner_discord_id) !== ownerId || String(snapshot.guild_id) !== guildId || !/^\d{15,22}$/.test(String(snapshot.discord_channel_id || '')) || !Array.isArray(snapshot.messages)) continue;
            // Newest first: a ticket that was closed twice keeps its latest snapshot.
            if (!archives.has(String(snapshot.discord_channel_id))) archives.set(String(snapshot.discord_channel_id), await normalizeTicketActorNames(snapshot));
          } catch (error) { console.warn('Ticket archive attachment could not be read:', error.message); }
        }
        if (batch.size < 100 || archives.size >= 500) break;
      }
    }
    return res.json({ ok: true, archives: [...archives.values()] });
  } catch (error) {
    console.error('Ticket archive scan failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Could not load archived ticket transcripts' });
  }
});

app.post('/tickets/:channelId/archive', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.body?.guild_id || ''), ownerId = String(req.body?.owner_discord_id || '');
  const channelId = String(req.params.channelId || ''), messagesSaved = Number(req.body?.messages_saved || 0);
  if (!/^\d{15,22}$/.test(guildId) || !/^\d{15,22}$/.test(ownerId) || !/^\d{15,22}$/.test(channelId) || messagesSaved < 1) {
    return res.status(400).json({ ok: false, error: 'Valid owner, guild, channel and saved message count are required' });
  }
  try {
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    const meta = await getTicketMeta(channel);
    if (!channel?.isTextBased() || !meta || String(meta.owner_discord_id || '') !== ownerId) {
      return res.status(404).json({ ok: false, error: 'Ticket not found for this owner/server' });
    }
    if (meta.status !== 'closed' || !meta.archive_pending) {
      return res.status(409).json({ ok: false, error: 'Ticket is not waiting for transcript archive' });
    }
    await channel.delete('Closed ticket transcript saved to the website');
    ticketMetaCache.delete(String(channel.id));
    return res.json({ ok: true, archived: true });
  } catch (error) {
    console.error('Closed ticket archive failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Could not archive the closed ticket channel' });
  }
});


// Discord attachment links expire. Exchange stored links for working ones.
app.post('/attachments/refresh', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const urls = Array.isArray(req.body?.urls) ? [...new Set(req.body.urls.map(String))] : [];
  if (!urls.length || urls.length > 50 || urls.some(url => !/^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\//.test(url))) {
    return res.status(400).json({ ok: false, error: 'Send 1 to 50 Discord attachment URLs.' });
  }
  try {
    const result = await client.rest.post('/attachments/refresh-urls', { body: { attachment_urls: urls } });
    return res.json({ ok: true, urls: Object.fromEntries((result?.refreshed_urls || []).map(row => [row.original, row.refreshed])) });
  } catch (error) {
    console.error('Attachment link refresh failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Discord could not refresh the attachment links.' });
  }
});

// Current Discord permissions of a dashboard user, so access ends when Discord access ends.
app.post('/users/:userId/guild-access', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const userId = String(req.params.userId || '');
  const guildIds = Array.isArray(req.body?.guild_ids) ? [...new Set(req.body.guild_ids.map(String))] : [];
  if (!/^\d{15,22}$/.test(userId) || guildIds.length > 200 || guildIds.some(id => !/^\d{15,22}$/.test(id))) {
    return res.status(400).json({ ok: false, error: 'Valid user and server IDs are required.' });
  }
  if (!client.isReady()) return res.status(503).json({ ok: false, error: 'Discord bot is not ready yet.' });
  const access = {};
  await Promise.all(guildIds.map(async guildId => {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) { access[guildId] = 'not_installed'; return; }
    if (guild.available === false) { access[guildId] = 'unknown'; return; }
    try {
      const member = await guild.members.fetch({ user: userId, force: true });
      access[guildId] = guild.ownerId === userId || member.permissions.has(PermissionFlagsBits.ManageGuild) ? 'allowed' : 'denied';
    } catch (error) {
      access[guildId] = [10007, 10013].includes(Number(error?.code)) ? 'denied' : 'unknown';
    }
  }));
  return res.json({ ok: true, access });
});

/** DMs may only go to people who are in the server the message is sent from. */
async function requireGuildMember(guild, userId) {
  try {
    return await guild.members.fetch({ user: String(userId), force: true });
  } catch (error) {
    if ([10007, 10013].includes(Number(error?.code))) {
      throw Object.assign(new Error('That Discord user is not a member of the selected server.'), { notMember: true });
    }
    throw error;
  }
}

// Live role list used by Staff & Teams and the panel builder.
app.get('/guilds/:guildId/roles', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok: false, error: 'Valid guild ID required' });
  try {
    const guild = await client.guilds.fetch(guildId);
    const roles = await guild.roles.fetch();
    return res.json({
      ok: true,
      roles: [...roles.values()].filter(role => role && !role.managed && role.id !== guild.id)
        .map(role => ({ id: role.id, name: role.name, position: role.position }))
        .sort((a, b) => b.position - a.position)
    });
  } catch (error) {
    console.error('Guild role lookup failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Could not load Discord roles. Confirm the bot is in this server and has View Server/Manage Roles access.' });
  }
});

// Member listing requires the privileged Server Members Intent in the Discord Developer Portal.
app.get('/guilds/:guildId/members', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  const roleId = String(req.query.role_id || '');
  if (!/^\d{15,22}$/.test(guildId) || (roleId && !/^\d{15,22}$/.test(roleId))) {
    return res.status(400).json({ ok: false, error: 'Valid guild ID and optional role_id are required.' });
  }
  try {
    const guild = await client.guilds.fetch(guildId);
    const role = roleId ? await guild.roles.fetch(roleId) : null;
    if (roleId && !role) return res.status(404).json({ ok: false, error: 'That Discord role no longer exists. Remove it from Staff & Teams and assign a current role.' });
    // Use Discord's REST member-list endpoint instead of gateway chunking.
    // Full guild.members.fetch() can stall/fail on larger servers even when the intent is enabled.
    const members = await guild.members.list({ limit: 1000 });
    const matching = [...members.values()].filter(member => !roleId || member.roles.cache.has(roleId)).slice(0, 1000);
    return res.json({
      ok: true,
      members: matching.map(member => ({
        id: member.id,
        username: member.user.username,
        display_name: member.displayName || member.user.globalName || member.user.username,
        avatar: member.displayAvatarURL({ size: 64 }),
        roles: [...member.roles.cache.values()].filter(r => r.id !== guild.id).map(r => ({ id: r.id, name: r.name }))
      }))
    });
  } catch (error) {
    console.error('Guild member lookup failed:', error.message);
    const intentHint = /intent|privileged|members/i.test(error.message)
      ? ' Enable Server Members Intent in Discord Developer Portal > Bot, then restart/redeploy the bot.'
      : ' Confirm the bot is in this server and can access its member list.';
    return res.status(502).json({ ok: false, error: 'Discord could not return the server member list.' + intentHint });
  }
});

app.get('/guilds/:guildId/status', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok: false, error: 'Valid guild ID required' });
  try {
    const guild = await client.guilds.fetch(guildId);
    const channels = await guild.channels.fetch().catch(() => new Map());
    return res.json({
      ok: true, bot_installed: true, guild_id: guild.id, guild_name: guild.name,
      icon: guild.iconURL({ size: 128 }), channels_count: channels.size,
      cached_panels: [...panelCache.values()].filter(p => String(p.guild_id) === guildId).length
    });
  } catch {
    return res.json({ ok: true, bot_installed: false, guild_id: guildId });
  }
});

// Channel and role choices for the panel builder. Data comes from the connected Discord server.
app.get('/guilds/:guildId/channels', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok: false, error: 'Valid guild ID required' });
  try {
    const guild = await client.guilds.fetch(guildId);
    const [channels, roles] = await Promise.all([guild.channels.fetch(), guild.roles.fetch().catch(() => null)]);
    return res.json({
      ok: true,
      channels: [...channels.values()].filter(c => c && [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildCategory].includes(c.type)).map(c => ({ id: c.id, name: c.name, type: c.type, parent_id: c.parentId || null })),
      roles: roles ? [...roles.values()].filter(r => !r.managed && r.id !== guild.id).map(r => ({ id: r.id, name: r.name, position: r.position })).sort((a,b) => b.position-a.position) : []
    });
  } catch (error) {
    console.error('Guild channel lookup failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Could not load channels. Check bot membership and View Channels permission.' });
  }
});

// Send a database-recorded image/text message to a channel or a server member DM.
app.post('/guilds/:guildId/messages', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || ''), channelId = String(req.body?.channel_id || '');
  const content = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const recipientId = String(req.body?.recipient_discord_id || '');
  const destinationType = String(req.body?.destination_type || 'channel');
  const imageData = typeof req.body?.image_data === 'string' ? req.body.image_data : '';
  const imageName = String(req.body?.image_name || 'message-image.png').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 190);
  const imageMime = String(req.body?.image_mime || '');
  const rawEmbeds = Array.isArray(req.body?.embeds) ? req.body.embeds : [];
  if (!/^\d{15,22}$/.test(guildId) || !['channel','user'].includes(destinationType)) return res.status(400).json({ ok: false, error: 'Choose a valid Discord server and destination type.' });
  if (destinationType === 'channel' && !/^\d{15,22}$/.test(channelId)) return res.status(400).json({ ok: false, error: 'Choose a valid channel in this server.' });
  if (destinationType === 'user' && !/^\d{15,22}$/.test(recipientId)) return res.status(400).json({ ok: false, error: 'Choose a member from this server for a direct message.' });
  if (rawEmbeds.length > 10) return res.status(400).json({ ok: false, error: 'Discord allows up to 10 embeds per message.' });
  if ((!content && !imageData && rawEmbeds.length === 0) || content.length > 2000) return res.status(400).json({ ok: false, error: 'Add a message, image or embed panel. Message text must be at most 2000 characters.' });
  let embeds = [];
  try {
    embeds = rawEmbeds.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid embed object.');
      return normalizeDiscordEmbedPayload(item);
    });
  } catch (error) {
    return res.status(400).json({ ok: false, error: `Invalid embed panel: ${error.message}` });
  }
  let files = [];
  if (imageData) {
    if (imageData.length > 4 * 1024 * 1024 || !['image/jpeg','image/png','image/gif','image/webp'].includes(imageMime)) return res.status(400).json({ ok: false, error: 'The image must be JPG, PNG, GIF, or WEBP and smaller than 3 MB.' });
    const bytes = Buffer.from(imageData, 'base64');
    if (!bytes.length || bytes.length > 3 * 1024 * 1024) return res.status(400).json({ ok: false, error: 'The uploaded image is too large or invalid.' });
    files = [new AttachmentBuilder(bytes, { name: imageName })];
  }
  try {
    const guild = await client.guilds.fetch(guildId);
    const allowedMentions = destinationType === 'user' && content.includes(`<@${recipientId}>`)
      ? { users: [recipientId], parse: [] } : { parse: [] };
    if (destinationType === 'user') {
      const member = await requireGuildMember(guild, recipientId);
      const sent = await member.send({ content, embeds, files, allowedMentions });
      return res.json({ ok: true, message_id: sent.id, destination_name: member.displayName || member.user.username, destination_type: 'user' });
    }
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isTextBased?.() || String(channel.guildId || '') !== guildId || typeof channel.send !== 'function') {
      return res.status(404).json({ ok: false, error: 'That text channel is not available in the selected server.' });
    }
    const sent = await channel.send({ content, embeds, files, allowedMentions });
    return res.json({ ok: true, message_id: sent.id, destination_name: channel.name, destination_type: 'channel' });
  } catch (error) {
    if (error?.notMember) return res.status(404).json({ ok: false, error: error.message });
    console.error('Discord group message send failed:', error.message, error?.code || '');
    if (Number(error?.code) === 50007) {
      return res.status(403).json({ ok: false, error: 'Discord blocked this DM (50007). The recipient must allow direct messages from server members, share the server with this bot, and not have blocked the bot.' });
    }
    return res.status(502).json({ ok: false, error: `Discord could not send the message${error?.code ? ` (code ${error.code})` : ''}: ${String(error?.message || 'Check bot permissions and recipient settings.').slice(0, 160)}` });
  }
});

const scheduledMessageStorePath = process.env.SCHEDULE_STORE_PATH || path.join(process.cwd(), '.scheduled-messages.json');
const scheduledMessages = new Map();
const scheduledMessageResults = new Map();
const messageAutomationRules = new Map();
const messageAutomationResults = new Map();
let scheduledMessagePollRunning = false;

function scheduledMessageKey(guildId, scheduleId) {
  return `${String(guildId)}:${String(scheduleId)}`;
}

function mysqlUtcDateTime(milliseconds) {
  return new Date(milliseconds).toISOString().slice(0, 19).replace('T', ' ');
}

function mysqlUtcMilliseconds(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return NaN;
  return Date.parse(`${text.replace(' ', 'T')}Z`);
}

async function saveScheduledMessageStore() {
  const payload = JSON.stringify({
    schedules: [...scheduledMessages.values()],
    results: [...scheduledMessageResults.values()],
    automations: [...messageAutomationRules.values()],
    automation_results: [...messageAutomationResults.values()]
  });
  try {
    await fs.mkdir(path.dirname(scheduledMessageStorePath), { recursive: true });
    await fs.writeFile(scheduledMessageStorePath, payload, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.error('Scheduled-message cache could not be persisted:', error.message);
  }
}

async function loadScheduledMessageStore() {
  try {
    const saved = JSON.parse(await fs.readFile(scheduledMessageStorePath, 'utf8'));
    for (const schedule of (Array.isArray(saved.schedules) ? saved.schedules : [])) {
      if (/^\d{15,22}$/.test(String(schedule.guild_id || '')) && /^\d{1,20}$/.test(String(schedule.id || ''))) {
        scheduledMessages.set(scheduledMessageKey(schedule.guild_id, schedule.id), schedule);
      }
    }
    for (const result of (Array.isArray(saved.results) ? saved.results : [])) {
      if (/^\d{15,22}$/.test(String(result.guild_id || '')) && /^\d{1,20}$/.test(String(result.schedule_id || ''))) {
        scheduledMessageResults.set(scheduledMessageKey(result.guild_id, result.schedule_id), result);
      }
    }
    for (const rule of (Array.isArray(saved.automations) ? saved.automations : [])) {
      if (/^\d{15,22}$/.test(String(rule.guild_id || '')) && /^\d{1,20}$/.test(String(rule.id || ''))) messageAutomationRules.set(scheduledMessageKey(rule.guild_id, rule.id), rule);
    }
    for (const result of (Array.isArray(saved.automation_results) ? saved.automation_results : [])) {
      if (/^\d{15,22}$/.test(String(result.guild_id || '')) && /^\d{1,20}$/.test(String(result.automation_id || '')) && /^[A-Za-z0-9_-]{8,80}$/.test(String(result.result_id || ''))) messageAutomationResults.set(`${result.guild_id}:${result.result_id}`, result);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Scheduled-message cache could not be loaded:', error.message);
  }
}

function nextBirthdayUtc(eventDate, sendTime, timezone, now = new Date()) {
  const dateMatch = String(eventDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = String(sendTime || '').match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
  if (!dateMatch || !timeMatch) throw new Error('Birthday date or send time is invalid.');
  const month = Number(dateMatch[2]), day = Number(dateMatch[3]);
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const localParts = date => Object.fromEntries(formatter.formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  const localNow = localParts(now);
  const toUtc = (year, monthNumber, dayNumber, hour, minute) => {
    const desired = Date.UTC(year, monthNumber - 1, dayNumber, hour, minute, 0);
    let guess = desired;
    for (let attempt = 0; attempt < 4; attempt++) {
      const p = localParts(new Date(guess));
      const shownAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      guess += desired - shownAsUtc;
    }
    return guess;
  };
  for (let offset = 0; offset < 9; offset++) {
    const year = localNow.year + offset;
    const dayToUse = month === 2 && day === 29 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1 ? 28 : day;
    const candidate = toUtc(year, month, dayToUse, Number(timeMatch[1]), Number(timeMatch[2]));
    if (candidate > now.getTime()) return mysqlUtcDateTime(candidate);
  }
  throw new Error('Could not calculate the next birthday send time.');
}

function normalizeDiscordEmbedPayload(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Invalid embed object.');
  }
  const embed = { ...item };
  if (typeof embed.color === 'string') {
    const value = embed.color.trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) embed.color = Number.parseInt(value.slice(1), 16);
    else if (/^0x[0-9a-f]{1,6}$/i.test(value)) embed.color = Number.parseInt(value.slice(2), 16);
    else if (/^\d+$/.test(value)) embed.color = Number.parseInt(value, 10);
    else throw new Error(`Invalid embed color: ${value}`);
  }
  if (embed.color !== undefined && (!Number.isInteger(embed.color) || embed.color < 0 || embed.color > 0xFFFFFF)) {
    throw new Error('Embed color must be a valid 24-bit integer or a hex color such as #16a34a.');
  }
  return EmbedBuilder.from(embed).toJSON();
}

function cleanScheduledMessage(schedule, guildId) {
  const id = String(schedule?.id || '');
  const ownerId = String(schedule?.owner_discord_id || '');
  const channelId = String(schedule?.channel_id || '');
  const type = String(schedule?.schedule_type || '');
  const destinationType = String(schedule?.destination_type || 'channel');
  const timezone = String(schedule?.timezone || '');
  const nextRunMs = mysqlUtcMilliseconds(schedule?.next_run_at);
  if (!/^\d{1,20}$/.test(id) || !/^\d{15,22}$/.test(ownerId) || !/^\d{15,22}$/.test(channelId) || !['channel','user'].includes(destinationType) ||
      !['birthday', 'congratulations'].includes(type) || String(schedule?.guild_id || '') !== guildId ||
      !Number.isFinite(nextRunMs) || !String(schedule?.recipient_name || '').trim() ||
      String(schedule?.message_template || '').length > 2000) return null;
  let embeds = [];
  try {
    const raw = typeof schedule?.embed_json === 'string' && schedule.embed_json ? JSON.parse(schedule.embed_json) : (Array.isArray(schedule?.embeds) ? schedule.embeds : []);
    if (!Array.isArray(raw) || raw.length > 10) return null;
    embeds = raw.map(normalizeDiscordEmbedPayload);
  } catch { return null; }
  if (!String(schedule?.message_template || '').trim() && embeds.length === 0 && !String(schedule?.image_data || '')) return null;
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); } catch { return null; }
  return {
    id, owner_discord_id: ownerId, guild_id: guildId, channel_id: channelId, destination_type: destinationType,
    schedule_type: type, occasion_type: ['birthday','congratulations'].includes(String(schedule?.occasion_type)) ? String(schedule.occasion_type) : type, recurrence_type: ['yearly','once'].includes(String(schedule?.recurrence_type)) ? String(schedule.recurrence_type) : (type === 'birthday' ? 'yearly' : 'once'), embeds, recipient_name: String(schedule.recipient_name).slice(0, 190),
    recipient_discord_id: /^\d{15,22}$/.test(String(schedule.recipient_discord_id || '')) ? String(schedule.recipient_discord_id) : '',
    event_date: String(schedule.event_date || ''), send_time: String(schedule.send_time || ''), timezone,
    message_template: String(schedule.message_template).slice(0, 2000),
    image_data: typeof schedule.image_data === 'string' && schedule.image_data.length <= 4 * 1024 * 1024 ? schedule.image_data : '',
    image_name: String(schedule.image_name || 'scheduled-message.png').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 190),
    image_mime: ['image/jpeg','image/png','image/gif','image/webp'].includes(String(schedule.image_mime || '')) ? String(schedule.image_mime) : '',
    is_enabled: Number(schedule.is_enabled) === 1,
    status: String(schedule.status || 'scheduled'), next_run_at: String(schedule.next_run_at)
  };
}

app.post('/guilds/:guildId/scheduled-messages/sync', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok: false, error: 'Valid Discord server ID required.' });
  const rows = req.body?.schedules;
  if (!Array.isArray(rows) || rows.length > 1000) return res.status(400).json({ ok: false, error: 'A schedule list with at most 1000 rows is required.' });
  const received = new Set();
  if (req.body?.replace !== false) for (const key of scheduledMessages.keys()) if (key.startsWith(`${guildId}:`)) scheduledMessages.delete(key);
  for (const row of rows) {
    const clean = cleanScheduledMessage(row, guildId);
    if (!clean) continue;
    const key = scheduledMessageKey(guildId, clean.id);
    received.add(key);
    const current = scheduledMessages.get(key);
    const pendingResult = scheduledMessageResults.get(key);
    if (pendingResult && current) {
      // Keep the worker's post-send run time until the website records its result.
      clean.next_run_at = current.next_run_at;
      clean.status = current.status;
      clean.is_enabled = current.is_enabled;
    }
    if (clean.is_enabled && ['scheduled', 'retry'].includes(clean.status)) scheduledMessages.set(key, clean);
    else scheduledMessages.delete(key);
  }
  await saveScheduledMessageStore();
  return res.json({ ok: true, synced: received.size });
});

app.get('/guilds/:guildId/scheduled-messages/results', (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok: false, error: 'Valid Discord server ID required.' });
  const results = [...scheduledMessageResults.values()].filter(result => result.guild_id === guildId);
  return res.json({ ok: true, results });
});

app.post('/guilds/:guildId/scheduled-messages/ack', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const guildId = String(req.params.guildId || '');
  const ids = Array.isArray(req.body?.schedule_ids) ? req.body.schedule_ids.map(String).filter(id => /^\d{1,20}$/.test(id)).slice(0, 1000) : [];
  if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok: false, error: 'Valid Discord server ID required.' });
  for (const id of ids) scheduledMessageResults.delete(scheduledMessageKey(guildId, id));
  await saveScheduledMessageStore();
  return res.json({ ok: true, acknowledged: ids.length });
});

function cleanMessageAutomation(rule, guildId) {
  const id = String(rule?.id || ''), ownerId = String(rule?.owner_discord_id || '');
  const condition = String(rule?.condition_type || ''), destinationType = String(rule?.destination_type || 'channel');
  const destinationId = String(rule?.destination_id || ''), roleId = String(rule?.role_id || '');
  const eventAt = String(rule?.event_at || '');
  const validConditions = ['date_time','ticket_created','ticket_claimed','ticket_unclaimed','ticket_closed','panel_published','panel_disabled','member_join','member_leave','member_role_add','member_role_remove'];
  if (!/^\d{1,20}$/.test(id) || !/^\d{15,22}$/.test(ownerId) || String(rule?.guild_id || '') !== guildId || !validConditions.includes(condition)) return null;
  if (!['channel','user','ticket_creator'].includes(destinationType) || (destinationType === 'channel' && !/^\d{15,22}$/.test(destinationId)) || (destinationType === 'user' && destinationId !== 'event_member' && !/^\d{15,22}$/.test(destinationId)) || (destinationType === 'ticket_creator' && destinationId !== 'ticket_creator')) return null;
  if (['member_role_add','member_role_remove'].includes(condition) && !/^\d{15,22}$/.test(roleId)) return null;
  if (condition === 'date_time' && !Number.isFinite(mysqlUtcMilliseconds(eventAt))) return null;
  const message = String(rule?.message_template || '');
  const embedJson = String(rule?.embed_json || '');
  let embeds = []; try { embeds = embedJson ? JSON.parse(embedJson) : []; } catch { return null; }
  if (!Array.isArray(embeds) || embeds.length > 10 || embeds.some(item => !item || typeof item !== 'object' || Array.isArray(item))) return null;
  if ((!message.trim() && !embeds.length) || message.length > 2000) return null;
  const imageData = typeof rule?.image_data === 'string' && rule.image_data.length <= 4 * 1024 * 1024 ? rule.image_data : '';
  const imageMime = ['image/jpeg','image/png','image/gif','image/webp'].includes(String(rule?.image_mime || '')) ? String(rule.image_mime) : '';
  return { id, owner_discord_id: ownerId, guild_id: guildId, condition_type: condition, event_at: eventAt, role_id: roleId, destination_type: destinationType, destination_id: destinationId, destination_name: String(rule.destination_name || '').slice(0,190), message_template: message, embed_json: embedJson, image_data: imageData, image_name: String(rule.image_name || 'automation.png').replace(/[^A-Za-z0-9._-]/g,'-').slice(0,190), image_mime: imageMime, is_enabled: Number(rule.is_enabled) === 1, status: String(rule.status || 'active') };
}

app.post('/guilds/:guildId/message-automations/sync', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok:false,error:'Unauthorized' });
  const guildId = String(req.params.guildId || ''), rows = req.body?.automations;
  if (!/^\d{15,22}$/.test(guildId) || !Array.isArray(rows) || rows.length > 500) return res.status(400).json({ ok:false,error:'A valid server and automation list with at most 500 rows are required.' });
  const received = new Set();
  if (req.body?.replace !== false) for (const key of messageAutomationRules.keys()) if (key.startsWith(`${guildId}:`)) messageAutomationRules.delete(key);
  for (const row of rows) {
    const clean = cleanMessageAutomation(row, guildId); if (!clean) continue;
    const key = scheduledMessageKey(guildId, clean.id); received.add(key);
    if (clean.is_enabled && clean.status === 'active') messageAutomationRules.set(key, clean); else messageAutomationRules.delete(key);
  }
  await saveScheduledMessageStore();
  return res.json({ ok:true,synced:received.size });
});

app.get('/guilds/:guildId/message-automations/results', (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok:false,error:'Unauthorized' });
  const guildId=String(req.params.guildId||''); if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok:false,error:'Valid server ID required.' });
  return res.json({ ok:true,results:[...messageAutomationResults.values()].filter(result=>result.guild_id===guildId) });
});

app.post('/guilds/:guildId/message-automations/ack', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok:false,error:'Unauthorized' });
  const guildId=String(req.params.guildId||''); if (!/^\d{15,22}$/.test(guildId)) return res.status(400).json({ ok:false,error:'Valid server ID required.' });
  const ids=Array.isArray(req.body?.result_ids)?req.body.result_ids.map(String).filter(id=>/^[A-Za-z0-9_-]{8,80}$/.test(id)).slice(0,500):[];
  for(const id of ids)messageAutomationResults.delete(`${guildId}:${id}`);
  await saveScheduledMessageStore(); return res.json({ok:true,acknowledged:ids.length});
});

async function sendAutomationMessage(rule, actorId, actorName, eventName, details = {}) {
  const guild=await client.guilds.fetch(rule.guild_id);
  const memberId=rule.destination_type==='ticket_creator'?String(details.ticket_creator_id||''):rule.destination_id==='event_member'?String(actorId||''):rule.destination_type==='user'?rule.destination_id:'';
  const displayName=String(actorName||rule.destination_name||'Discord member');
  const mention=/^\d{15,22}$/.test(memberId)?`<@${memberId}>`:displayName;
  const channelName=String(details.channel_name||details.channel||'');
  const panelName=String(details.panel_title||details.panel||'');
  const fill = value => String(value ?? '').replaceAll('{name}',displayName).replaceAll('{mention}',mention).replaceAll('{event}',eventName).replaceAll('{channel}',channelName).replaceAll('{panel}',panelName).replaceAll('{ticket}',channelName);
  const content=fill(rule.message_template).slice(0,2000);
  let embeds=[]; try { const raw=rule.embed_json ? JSON.parse(rule.embed_json) : []; embeds=raw.slice(0,10).map(item => { const e={...item}; for(const key of ['title','description','url']) if(typeof e[key]==='string') e[key]=fill(e[key]); if(e.author?.name)e.author={...e.author,name:fill(e.author.name)}; if(e.footer?.text)e.footer={...e.footer,text:fill(e.footer.text)}; if(Array.isArray(e.fields))e.fields=e.fields.slice(0,25).map(f=>({...f,name:fill(f.name),value:fill(f.value)})); return new EmbedBuilder(normalizeDiscordEmbedPayload(e)); }); } catch { throw new Error('Embed panel JSON is invalid. Edit the automation and check its JSON.'); }
  const allowedMentions=/^\d{15,22}$/.test(memberId)&&content.includes(`<@${memberId}>`)?{users:[memberId],parse:[]}:{parse:[]};
  const files=[]; if(rule.image_data&&rule.image_mime){const bytes=Buffer.from(rule.image_data,'base64');if(bytes.length&&bytes.length<=3*1024*1024)files.push(new AttachmentBuilder(bytes,{name:rule.image_name||'automation.png'}));}
  if(rule.destination_type==='channel'){
    const channel=await guild.channels.fetch(rule.destination_id);
    if(!channel?.isTextBased?.()||typeof channel.send!=='function')throw new Error('Destination channel is not available or the bot cannot send messages.');
    const sent=await channel.send({content:content||undefined,embeds,files,allowedMentions});return{message_id:sent.id,destination_name:channel.name,message_text:content||'[Embed panel]'};
  }
  const target=memberId?await requireGuildMember(guild,memberId):null;
  if(!target)throw new Error('The target Discord user could not be fetched.');
  const sent=await target.send({content:content||undefined,embeds,files,allowedMentions});return{message_id:sent.id,destination_name:target.displayName||target.user.username,message_text:content||'[Embed panel]'};
}

async function dispatchMessageAutomations(condition, guildId, actorId='', actorName='Discord', entityId='', details={}) {
  if(!client.isReady())return;
  const matches=[...messageAutomationRules.values()].filter(rule=>rule.guild_id===guildId&&rule.condition_type===condition&&(!rule.role_id||rule.role_id===String(details.role_id||'')));
  for(const rule of matches){
    const resultId=crypto.randomUUID().replaceAll('-','');
    try{
      const sent=await sendAutomationMessage(rule,actorId,actorName,condition.replaceAll('_',' '),details);
      messageAutomationResults.set(`${guildId}:${resultId}`,{result_id:resultId,automation_id:rule.id,owner_discord_id:rule.owner_discord_id,guild_id:guildId,condition_type:condition,destination_type:rule.destination_type,destination_id:rule.destination_id,destination_name:sent.destination_name,message_text:sent.message_text,discord_message_id:sent.message_id,status:'sent',error:'',created_at:mysqlUtcDateTime(Date.now())});
    }catch(error){
      messageAutomationResults.set(`${guildId}:${resultId}`,{result_id:resultId,automation_id:rule.id,owner_discord_id:rule.owner_discord_id,guild_id:guildId,condition_type:condition,destination_type:rule.destination_type,destination_id:rule.destination_id,destination_name:rule.destination_name,message_text:rule.message_template,discord_message_id:'',status:'failed',error:String(error?.message||'Discord send failed').slice(0,220),created_at:mysqlUtcDateTime(Date.now())});
    }
  }
  if(matches.length)await saveScheduledMessageStore();
}

async function deliverScheduledMessage(schedule) {
  const guildId = String(schedule.guild_id || ''), channelId = String(schedule.channel_id || '');
  const recipientId = String(schedule.recipient_discord_id || '');
  const name = String(schedule.recipient_name || '');
  const mention = /^\d{15,22}$/.test(recipientId) ? `<@${recipientId}>` : name;
  const eventLabel = schedule.occasion_type === 'congratulations' ? 'Congratulations' : 'Birthday';
  const dateLabel = String(schedule.event_date || '');
  const fillText = value => String(value ?? '').replaceAll('{name}', name).replaceAll('{mention}', mention).replaceAll('{event}', eventLabel).replaceAll('{date}', dateLabel).slice(0, 4096);
  const fillDeep = value => {
    if (typeof value === 'string') return fillText(value);
    if (Array.isArray(value)) return value.map(fillDeep);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillDeep(item)]));
    return value;
  };
  const content = fillText(schedule.message_template || '').slice(0, 2000);
  let channel = null;
  try {
    const guild = await client.guilds.fetch(guildId);
    if (schedule.destination_type === 'user') {
      channel = await client.users.fetch(recipientId);
      if (!channel) throw new Error('The scheduled DM recipient could not be fetched.');
    } else {
      channel = await guild.channels.fetch(channelId);
      if (!channel?.isTextBased?.() || String(channel.guildId || '') !== guildId || typeof channel.send !== 'function') throw new Error('The scheduled text channel is no longer available in this server.');
    }
    const allowedMentions = /^\d{15,22}$/.test(recipientId) && content.includes(`<@${recipientId}>`)
      ? { users: [recipientId], parse: [] } : { parse: [] };
    const files = [];
    if (schedule.image_data && schedule.image_mime) {
      const bytes = Buffer.from(schedule.image_data, 'base64');
      if (bytes.length > 0 && bytes.length <= 3 * 1024 * 1024) files.push(new AttachmentBuilder(bytes, { name: schedule.image_name || 'scheduled-message.png' }));
    }
    const embeds = (Array.isArray(schedule.embeds) ? schedule.embeds : []).slice(0, 10).map(item => EmbedBuilder.from(fillDeep(item)).toJSON());
    const sent = await channel.send({ content, embeds, files, allowedMentions });
    return { success: true, message_id: sent.id, channel_name: schedule.destination_type === 'user' ? (channel.displayName || channel.user.username) : channel.name, message_text: content || (embeds[0]?.title || `${eventLabel} embed`) };
  } catch (error) {
    return { success: false, error: String(error?.message || 'Discord message send failed').slice(0, 220), channel_name: channel?.name || '', message_text: content };
  }
}

async function pollScheduledMessages() {
  if (scheduledMessagePollRunning || !client.isReady()) return;
  scheduledMessagePollRunning = true;
  try {
    const due = [...scheduledMessages.entries()].filter(([, schedule]) =>
      schedule.is_enabled && ['scheduled', 'retry'].includes(schedule.status) && mysqlUtcMilliseconds(schedule.next_run_at) <= Date.now()
    );
    for (const [key, schedule] of due) {
      schedule.status = 'sending';
      scheduledMessages.set(key, schedule);
      await saveScheduledMessageStore();
      const result = await deliverScheduledMessage(schedule);
      const now = new Date();
      let nextRunAt = schedule.next_run_at;
      let status = 'retry';
      let enabled = true;
      let error = result.error || '';
      if (result.success && schedule.schedule_type === 'birthday') {
        try {
          nextRunAt = nextBirthdayUtc(schedule.event_date, schedule.send_time, schedule.timezone, new Date(now.getTime() + 1000));
          status = 'scheduled'; error = '';
        } catch (nextError) { error = nextError.message; nextRunAt = mysqlUtcDateTime(now.getTime() + 5 * 60 * 1000); }
      } else if (result.success) {
        status = 'completed'; enabled = false; error = '';
      } else {
        nextRunAt = mysqlUtcDateTime(now.getTime() + 5 * 60 * 1000);
      }
      schedule.status = status;
      schedule.is_enabled = enabled;
      schedule.next_run_at = nextRunAt;
      scheduledMessages.set(key, schedule);
      scheduledMessageResults.set(key, {
        schedule_id: schedule.id, owner_discord_id: schedule.owner_discord_id, guild_id: schedule.guild_id,
        channel_id: schedule.channel_id, destination_type: schedule.destination_type || 'channel', recipient_discord_id: schedule.recipient_discord_id || '', recipient_name: schedule.recipient_name,
        schedule_type: schedule.schedule_type, occasion_type: schedule.occasion_type || schedule.schedule_type, recurrence_type: schedule.recurrence_type || (schedule.schedule_type === 'birthday' ? 'yearly' : 'once'), success: result.success, status, is_enabled: enabled,
        next_run_at: nextRunAt, channel_name: result.channel_name || '', message_text: result.message_text || '',
        discord_message_id: result.message_id || '', error, last_sent_at: result.success ? mysqlUtcDateTime(now.getTime()) : ''
      });
      await saveScheduledMessageStore();
    }
    const dueAutomations = [...messageAutomationRules.entries()].filter(([, rule]) => rule.condition_type === 'date_time' && mysqlUtcMilliseconds(rule.event_at) <= Date.now());
    for (const [key, rule] of dueAutomations) {
      messageAutomationRules.delete(key);
      const resultId = crypto.randomUUID().replaceAll('-', '');
      try {
        const sent = await sendAutomationMessage(rule, rule.destination_type === 'user' ? rule.destination_id : '', rule.destination_name, 'scheduled message');
        messageAutomationResults.set(`${rule.guild_id}:${resultId}`, { result_id:resultId,automation_id:rule.id,owner_discord_id:rule.owner_discord_id,guild_id:rule.guild_id,condition_type:'date_time',destination_type:rule.destination_type,destination_id:rule.destination_id,destination_name:sent.destination_name,message_text:sent.message_text,discord_message_id:sent.message_id,status:'sent',error:'',created_at:mysqlUtcDateTime(Date.now()) });
      } catch (error) {
        messageAutomationResults.set(`${rule.guild_id}:${resultId}`, { result_id:resultId,automation_id:rule.id,owner_discord_id:rule.owner_discord_id,guild_id:rule.guild_id,condition_type:'date_time',destination_type:rule.destination_type,destination_id:rule.destination_id,destination_name:rule.destination_name,message_text:rule.message_template,discord_message_id:'',status:'failed',error:String(error?.message||'Discord send failed').slice(0,220),created_at:mysqlUtcDateTime(Date.now()) });
      }
      await saveScheduledMessageStore();
    }
  } catch (error) {
    console.error('Scheduled message poll failed:', error.message);
  } finally {
    scheduledMessagePollRunning = false;
  }
}

// OAuth code exchange. The PHP callback must validate OAuth state first.
app.post('/oauth/discord/exchange', async (req, res) => {
  if (!authorized(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  if (!discordClientId || !discordClientSecret) {
    return res.status(500).json({
      ok: false,
      error: 'Discord OAuth environment variables are missing'
    });
  }

  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const redirectUri =
    typeof req.body?.redirect_uri === 'string'
      ? req.body.redirect_uri.trim()
      : '';

  if (!code || code.length > 2048) {
    return res.status(400).json({ ok: false, error: 'Missing or invalid authorization code' });
  }
  if (redirectUri !== discordRedirectUri) {
    return res.status(400).json({ ok: false, error: 'Invalid redirect URI' });
  }

  try {
    const form = new URLSearchParams({
      client_id: discordClientId,
      client_secret: discordClientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: discordRedirectUri
    });

    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(15000)
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));

    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error('Discord OAuth token exchange failed. HTTP:', tokenResponse.status);
      return res.status(502).json({
        ok: false,
        error: 'Discord authorization failed. Please log in again.'
      });
    }

    const headers = { Authorization: `Bearer ${tokenData.access_token}` };
    const [userResponse, guildResponse] = await Promise.all([
      fetch('https://discord.com/api/v10/users/@me', {
        headers, signal: AbortSignal.timeout(15000)
      }),
      fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers, signal: AbortSignal.timeout(15000)
      })
    ]);
    const user = await userResponse.json().catch(() => ({}));
    const guilds = await guildResponse.json().catch(() => []);

    if (!userResponse.ok || !user.id || !guildResponse.ok || !Array.isArray(guilds)) {
      return res.status(502).json({
        ok: false,
        error: 'Could not load Discord profile or servers'
      });
    }

    const manageableGuilds = guilds.filter(guild => {
      try {
        const permissions = BigInt(guild.permissions || '0');
        return guild.owner === true ||
          (permissions & 0x20n) !== 0n ||
          (permissions & 0x8n) !== 0n;
      } catch {
        return false;
      }
    }).map(guild => ({
      id: guild.id,
      name: guild.name,
      icon: guild.icon || null,
      owner: guild.owner === true,
      permissions: guild.permissions
    }));

    return res.json({
      ok: true,
      user: {
        id: user.id,
        username: user.username,
        global_name: user.global_name || null,
        avatar: user.avatar || null
      },
      guilds: manageableGuilds
    });
  } catch (error) {
    console.error('OAuth exchange error:', error.message);
    return res.status(502).json({
      ok: false,
      error: 'Could not contact Discord. Please try again.'
    });
  }
});

// Website calls this endpoint to publish a panel. Cache the panel's questions
// here so the Discord button does not need a Render -> InfinityFree API call.
app.post('/publish-panel', async (req, res) => {
  if (!authorized(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  try {
    const {
      panel_id, guild_id, channel_id, message_id, title, description, questions, settings = {}, owner_discord_id
    } = req.body || {};

    const id = String(panel_id || '');
    if (
      !/^\d+$/.test(id) ||
      !/^\d{15,22}$/.test(String(guild_id || '')) ||
      !/^\d{15,22}$/.test(String(channel_id || '')) || !/^\d{15,22}$/.test(String(owner_discord_id || '')) ||
      typeof title !== 'string' || !title.trim() ||
      !Array.isArray(questions) ||
      questions.length < 1 ||
      questions.length > 5 ||
      questions.some(q => typeof q !== 'string' || !q.trim())
    ) {
      return res.status(400).json({
        ok: false,
        error: 'Missing fields or invalid questions (1-5).'
      });
    }

    if (!client.isReady()) {
      return res.status(503).json({ ok: false, error: 'Discord bot is not ready yet.' });
    }

    const guild = await client.guilds.fetch(String(guild_id));
    const channel = await guild.channels.fetch(String(channel_id));
    let previousSequence = Number(panelCache.get(id)?.ticket_sequence || 0);
    if (typeof message_id === 'string' && /^\d{15,22}$/.test(message_id) && channel?.isTextBased()) {
      const oldMessage = await channel.messages.fetch(message_id).catch(() => null);
      const oldPanel = oldMessage?.embeds?.[0] ? await decodePanelMessage(oldMessage) : null;
      if (oldPanel && String(oldPanel.id) === id) previousSequence = Math.max(previousSequence, Number(oldPanel.ticket_sequence || 0));
    }

    if (!channel || !channel.isTextBased() || !channel.send) {
      return res.status(400).json({
        ok: false,
        error: 'Channel not found or not a text channel.'
      });
    }

    const safeSettings = settings && typeof settings === 'object' ? settings : {};
    const safePanel = {
      id, guild_id: String(guild_id), owner_discord_id: String(owner_discord_id),
      title: String(title).slice(0, 256),
      description: String(description || 'Click below to open a ticket.').slice(0, 4000),
      questions: questions.map(q => String(q).trim().slice(0, 200)),
      form_fields: Array.isArray(req.body.form_fields) ? req.body.form_fields.slice(0, 5) : [],
      settings: safeSettings,
      ticket_sequence: previousSequence,
      channel_id: String(channel_id),
      message_id: typeof message_id === 'string' ? message_id : ''
    };
    const colourText = /^#[0-9a-fA-F]{6}$/.test(String(safeSettings.panel_colour || '')) ? String(safeSettings.panel_colour) : '#78C841';
    const panelStorageData = panelStorage(safePanel);
    const footerText = panelStorageData.footer;
    const embed = new EmbedBuilder()
      .setTitle(safePanel.title)
      .setColor(colourText)
      .setFooter({ text: footerText });
    if (panelStorageData.description) embed.setDescription(panelStorageData.description);
    if (/^https:\/\//i.test(String(safeSettings.thumbnail_url || ''))) embed.setThumbnail(String(safeSettings.thumbnail_url).slice(0, 500));
    if (/^https:\/\//i.test(String(safeSettings.image_url || ''))) embed.setImage(String(safeSettings.image_url).slice(0, 500));
    const styleMap = { Primary: ButtonStyle.Primary, Secondary: ButtonStyle.Secondary, Success: ButtonStyle.Success, Danger: ButtonStyle.Danger };
    const button = new ButtonBuilder().setCustomId('dh_open:' + id).setLabel(String(safeSettings.button_text || 'Open Ticket').slice(0, 80)).setStyle(styleMap[safeSettings.button_colour] || ButtonStyle.Danger);
    const emoji = String(safeSettings.button_emoji || '').trim();
    if (emoji && emoji.length <= 20) { try { button.setEmoji(emoji); } catch {} }
    const row = new ActionRowBuilder().addComponents(button);

    let message = null;
    if (typeof message_id === 'string' && /^\d{15,22}$/.test(message_id)) {
      try {
        const existingMessage = await channel.messages.fetch(message_id);
        message = await existingMessage.edit({
          embeds: [embed], components: [row],
          ...panelAttachmentEditOptions(existingMessage, panelStorageData)
        });
      } catch (editError) {
        console.warn(`Existing panel message ${message_id} could not be edited; publishing a replacement.`);
      }
    }
    if (!message) message = await channel.send({
      embeds: [embed], components: [row],
      ...(panelStorageData.file ? { files: [panelStorageData.file] } : {})
    });
    safePanel.channel_id = String(channel.id); safePanel.message_id = String(message.id);
    // Keep the published message reference in the cache for durable per-panel counters.
    panelCache.set(id, safePanel);
    recordEvent('panel_published', guild.id, '', 'Dibiaa Bot', 'panel', id, { channel_id: channel.id });

    // Avoid a Render -> InfinityFree request here; free-hosting challenges may return HTML.
    console.log(`Panel ${id} ${message.id === message_id ? 'updated' : 'published'}. Discord message: ${message.id}`);

    return res.json({
      ok: true,
      message_id: message.id,
      channel_id: channel.id,
      updated_existing: Boolean(message_id && message.id === message_id)
    });
  } catch (error) {
    console.error('Panel publish error:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Panel publish failed'
    });
  }
});

app.post('/panel-reset-counter', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const { panel_id, guild_id, channel_id, message_id, owner_discord_id } = req.body || {};
  if (!/^\d+$/.test(String(panel_id || '')) || !/^\d{15,22}$/.test(String(guild_id || '')) ||
      !/^\d{15,22}$/.test(String(channel_id || '')) || !/^\d{15,22}$/.test(String(message_id || '')) ||
      !/^\d{15,22}$/.test(String(owner_discord_id || ''))) {
    return res.status(400).json({ ok: false, error: 'Invalid panel reset request.' });
  }
  try {
    const guild = await client.guilds.fetch(String(guild_id));
    const channel = await guild.channels.fetch(String(channel_id));
    if (!channel?.isTextBased()) return res.status(404).json({ ok: false, error: 'Panel channel not found.' });
    const message = await channel.messages.fetch(String(message_id));
    const decoded = await decodePanelMessage(message);
    const cached = panelCache.get(String(panel_id));
    const panel = decoded || (cached && String(cached.guild_id) === String(guild_id) ? cached : null);
    if (!panel || String(panel.id) !== String(panel_id) || String(panel.guild_id) !== String(guild_id) || String(panel.owner_discord_id) !== String(owner_discord_id)) {
      return res.status(403).json({ ok: false, error: 'Panel ownership could not be verified from the published Discord message. Open Edit Panel and publish it again, then retry reset.' });
    }
    panel.ticket_sequence = 0;
    panel.channel_id = String(channel_id);
    panel.message_id = String(message_id);
    await updatePanelMessage(panel, message);
    recordEvent('panel_ticket_counter_reset', guild.id, String(owner_discord_id), 'Workspace owner', 'panel', String(panel_id));
    return res.json({ ok: true, next_ticket_number: 1 });
  } catch (error) {
    console.error('Panel ticket counter reset failed:', error);
    const discordCode = error?.code ? ` (Discord code ${error.code})` : '';
    const detail = String(error?.message || 'Unknown Discord API error').slice(0, 180);
    return res.status(502).json({ ok: false, error: `Could not reset the panel ticket counter${discordCode}: ${detail}` });
  }
});

app.post('/panel-toggle', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const { panel_id, guild_id, channel_id, message_id, enabled, owner_discord_id } = req.body || {};
  if (!/^\d+$/.test(String(panel_id || '')) || !/^\d{15,22}$/.test(String(guild_id || '')) ||
      !/^\d{15,22}$/.test(String(channel_id || '')) || !/^\d{15,22}$/.test(String(message_id || '')) || !/^\d{15,22}$/.test(String(owner_discord_id || '')) ||
      typeof enabled !== 'boolean') {
    return res.status(400).json({ ok: false, error: 'Invalid panel toggle request.' });
  }
  try {
    const guild = await client.guilds.fetch(String(guild_id));
    const channel = await guild.channels.fetch(String(channel_id));
    if (!channel || !channel.isTextBased()) return res.status(404).json({ ok: false, error: 'Panel channel not found.' });
    const message = await channel.messages.fetch(String(message_id));
    const oldEmbed = message.embeds[0];
    let panel = panelCache.get(String(panel_id));
    const storedPanel = await decodePanelMessage(message);
    if (storedPanel) panel = hydratePanelData(storedPanel, oldEmbed);
    if (!panel || String(panel.owner_discord_id || '') !== String(owner_discord_id) || String(panel.guild_id || '') !== String(guild_id)) return res.status(404).json({ ok: false, error: 'Panel configuration could not be recovered for this owner/server.' });
    panel.settings = { ...(panel.settings || {}), enabled: enabled ? 1 : 0 };
    panel.channel_id = String(channel_id); panel.message_id = String(message_id);
    panelCache.set(String(panel_id), panel);
    const panelStorageData = panelStorage(panel);
    const embed = oldEmbed ? EmbedBuilder.from(oldEmbed).setFooter({ text: panelStorageData.footer }).setDescription(panelStorageData.description || null) : null;
    const rows = message.components.map(row => {
      const actionRow = ActionRowBuilder.from(row);
      actionRow.setComponents(actionRow.components.map(component => {
        const b = ButtonBuilder.from(component);
        return b.setDisabled(!enabled);
      }));
      return actionRow;
    });
    await message.edit({
      embeds: embed ? [embed] : [], components: rows,
      ...panelAttachmentEditOptions(message, panelStorageData)
    });
    recordEvent(enabled ? 'panel_enabled' : 'panel_disabled', guild.id, '', 'Dibiaa Bot', 'panel', String(panel_id));
    return res.json({ ok: true, enabled });
  } catch (error) {
    console.error('Panel toggle failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Could not update the Discord panel message.' });
  }
});

async function createTicketChannel({ guild, user, panel, description, panelMessage = null }) {
  if (!guild || !user) throw new Error('Tickets can only be opened inside a server.');
  const roleIds = supportRoleIds(panel);
  await guild.roles.fetch().catch(() => null);
  const ticketNumber = await allocatePanelTicketNumber(panel, guild, panelMessage);
  const overwrites = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
      ...(panel.settings?.permission_attachments === 0 ? [] : [PermissionFlagsBits.AttachFiles]),
      ...(panel.settings?.permission_embeds === 0 ? [] : [PermissionFlagsBits.EmbedLinks])] },
    { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels,
      PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles] }
  ];
  // Grant access to actual team members instead of role overwrites when practical.
  // This keeps role badges/role chips out of the ticket channel's member header.
  let supportMemberIds = [];
  let membersLoaded = false;
  if (roleIds.length) {
    const members = await guild.members.fetch().catch(() => null);
    if (members) { membersLoaded = true; supportMemberIds = [...members.values()]
      .filter(member => member.id !== user.id && member.id !== client.user.id && roleIds.some(roleId => member.roles.cache.has(roleId)))
      .map(member => member.id); }
  }
  if (membersLoaded && supportMemberIds.length <= 90) {
    for (const memberId of supportMemberIds) overwrites.push({ id: memberId, allow: [
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles,
      PermissionFlagsBits.EmbedLinks
    ] });
  } else {
    // Discord caps permission overwrites per channel. Large teams use role overwrites.
    for (const roleId of roleIds) if (guild.roles.cache.has(roleId)) overwrites.push({ id: roleId, allow: [
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles,
      PermissionFlagsBits.EmbedLinks
    ] });
  }
  const meta = {
    _type: 'dibiaa_ticket', owner_discord_id: String(panel.owner_discord_id || ''),
    guild_id: String(guild.id), user_id: String(user.id), user_name: String(user.username || 'user'),
    panel_id: String(panel.id), panel_title: String(panel.title || 'Support Ticket'),
    problem: problemFromDescription(description),
    ticket_number: ticketNumber.number, support_role_ids: roleIds,
    transcript_channel_id: String(panel.settings?.transcript_channel_id || ''),
    close_on_user_leave: Boolean(panel.settings?.close_on_user_leave),
    allow_user_close: panel.settings?.allow_user_close !== 0,
    status: 'open', claimed_by: '', claimed_name: '', claim_message_id: ''
  };
  const options = {
    name: ticketNumber.name, type: ChannelType.GuildText,
    topic: `${meta.panel_title.slice(0,90)} · Ticket #${ticketNumber.number} · Opened by ${String(user.username || 'user').slice(0,40)}`,
    permissionOverwrites: overwrites
  };
  const category = String(panel.settings?.ticket_category_id || ticketCategoryId || '');
  if (category && /^\d{15,22}$/.test(category)) options.parent = category;
  const channel = await guild.channels.create(options);
  meta.channel_id = String(channel.id);
  ticketMetaCache.set(String(channel.id), meta);
  recordEvent('ticket_created', guild.id, user.id, user.username, 'ticket', channel.id,
    { owner_discord_id: meta.owner_discord_id, panel_id: meta.panel_id, ticket_number: ticketNumber.number, ticket_creator_id: String(user.id), channel_name: channel.name, panel_title: panel.title || '' });
  const panelColour = /^#[0-9a-fA-F]{6}$/.test(String(panel.settings?.panel_colour || ''))
    ? Number.parseInt(String(panel.settings.panel_colour).slice(1), 16) : 0x78c841;
  const welcomeColour = /^#[0-9a-fA-F]{6}$/.test(String(panel.settings?.welcome_colour || ''))
    ? Number.parseInt(String(panel.settings.welcome_colour).slice(1), 16) : panelColour;
  const fillWelcomeTemplate = value => String(value || '')
    .replace(/\{user\}/gi, `<@${user.id}>`)
    .replace(/\{ticket_id\}/gi, `#${ticketNumber.number}`)
    .replace(/\{panel\}/gi, String(panel.title || 'Support'));
  const welcomeTitle = fillWelcomeTemplate(panel.settings?.welcome_title || `${String(panel.title || 'Support')} Request Received`).slice(0, 256);
  const welcomeMessage = fillWelcomeTemplate(panel.settings?.welcome_message || `Hello <@${user.id}>! Your ticket has been created successfully.\n\nPlease describe your issue clearly and share any relevant details or screenshots. The support team will review your request as soon as possible.`).slice(0, 4000);
  const welcomeEmbed = new EmbedBuilder()
    .setColor(welcomeColour)
    .setTitle(welcomeTitle)
    .setDescription(welcomeMessage)
    .addFields(
      { name: 'Ticket ID', value: `#${ticketNumber.number}`, inline: true },
      { name: 'Opened By', value: `<@${user.id}>`, inline: true }
    )
    .setFooter({ text: encodeTicketMeta(meta) })
    .setTimestamp();
  if (/^https:\/\//i.test(String(panel.settings?.welcome_thumbnail_url || ''))) {
    welcomeEmbed.setThumbnail(String(panel.settings.welcome_thumbnail_url).slice(0, 500));
  }
  if (/^https:\/\//i.test(String(panel.settings?.welcome_image_url || ''))) {
    welcomeEmbed.setImage(String(panel.settings.welcome_image_url).slice(0, 500));
  }
  const detailsEmbed = new EmbedBuilder()
    .setColor(panelColour)
    .setTitle('Ticket Details')
    .setDescription(String(description || 'No details provided.').slice(0, 4000))
    .setFooter({ text: 'Powered by Dibiaa Bot' });
  const buttons = [];
  // Who may press Close is checked on click, so staff keep the button when users may not close.
  // With the button hidden, the /close command still works.
  if (!panel.settings?.hide_close_button) {
    buttons.push(new ButtonBuilder().setCustomId('dh_close:' + channel.id).setLabel('Close Ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger));
    buttons.push(new ButtonBuilder().setCustomId('dh_close_reason:' + channel.id).setLabel('Close With Reason').setEmoji('📝').setStyle(ButtonStyle.Danger));
  }
  if (!panel.settings?.hide_claim_button) {
    buttons.push(new ButtonBuilder().setCustomId(`dh_claim:${channel.id}:${panel.id}`).setLabel('Claim Ticket').setEmoji('🙋').setStyle(ButtonStyle.Primary));
  }
  // Discord allows 6,000 embed characters per message; long answers get a message of their own.
  const splitDetails = embedLength(welcomeEmbed.data) + embedLength(detailsEmbed.data) > 6000;
  await channel.send({
    content: `<@${user.id}>`, embeds: splitDetails ? [welcomeEmbed] : [welcomeEmbed, detailsEmbed],
    components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [],
    allowedMentions: { users: [user.id], roles: [], parse: [] }
  });
  if (splitDetails) await channel.send({ embeds: [detailsEmbed], allowedMentions: { parse: [] } });
  return channel;
}
async function createPrivateTicketChannel(interaction, panel, description) {
  const panelMessage = interaction.message || await getPanelMessage(panel, interaction.guild);
  return createTicketChannel({ guild: interaction.guild, user: interaction.user, panel, description, panelMessage });
}

function supportHoursMessage(panel) {
  const settings = panel?.settings || {};
  if (settings.support_24_7 === true || Number(settings.support_24_7) === 1) return null;
  const enabledDays = Array.isArray(settings.support_hours) ? settings.support_hours : [];
  if (!enabledDays.length) return null; // no schedule configured = unrestricted
  const timezone = String(settings.support_timezone || 'Asia/Kolkata');
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date()).reduce((o, p) => (o[p.type] = p.value, o), {});
  } catch { return 'Support hours timezone is invalid. Please ask an admin to check the panel settings.'; }
  const day = parts.weekday;
  const nowMinutes = Number(parts.hour) * 60 + Number(parts.minute);
  const times = settings.support_hours_times || {};
  const current = times[day] || {};
  const parse = value => {
    const m = String(value || '').match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  if (enabledDays.includes(day)) {
    const start = parse(current.start), end = parse(current.end);
    if (start === null || end === null || start === end) return null;
    if (start < end && nowMinutes >= start && nowMinutes < end) return null;
    if (start > end && (nowMinutes >= start || nowMinutes < end)) return null;
  }
  const dayOrder = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const prev = dayOrder[(dayOrder.indexOf(day) + 6) % 7];
  const prevTimes = times[prev] || {};
  const prevStart = parse(prevTimes.start), prevEnd = parse(prevTimes.end);
  if (enabledDays.includes(prev) && prevStart !== null && prevEnd !== null && prevStart > prevEnd && nowMinutes < prevEnd) return null;
  return `Support is currently unavailable. Supported days: ${enabledDays.join(', ')} (${timezone}).`;
}

const closingTickets = new Set();
const closeCommand = {
  name: 'close', description: 'Close this ticket and save its transcript', contexts: [0],
  options: [{ type: 3, name: 'reason', description: 'Why the ticket is being closed', required: false, max_length: 500 }]
};
function closeDeniedMessage(meta) {
  return ticketOwnerMayClose(meta)
    ? 'Only the ticket owner or assigned support team can close this ticket.'
    : 'Only the assigned support team can close this ticket.';
}

client.on('interactionCreate', async interaction => {
  try {
    if (interaction.isButton() && interaction.customId.startsWith('dh_open:')) {
      const panelId = interaction.customId.slice('dh_open:'.length);
      recordEvent('panel_clicked', interaction.guildId, interaction.user.id, interaction.user.username, 'panel', panelId, { channel_id: interaction.channelId });
      let panel = panelCache.get(panelId);

      // Recover saved panel settings from the Discord message itself after a Render restart.
      if (!panel) {
        try {
          const message = await interaction.message.fetch();
          const recovered = await decodePanelMessage(message);
          if (recovered) {
            if (String(recovered.id) === panelId && Array.isArray(recovered.questions)) {
              panel = recovered;
              panelCache.set(panelId, panel);
            }
          }
        } catch (error) {
          console.error('Panel recovery failed:', error.message);
        }
      }

      if (panel) { panel.channel_id = interaction.channelId; panel.message_id = interaction.message.id; panelCache.set(String(panel.id), panel); }
      if (panel && panel.settings && panel.settings.enabled === 0) { await interaction.reply({ content: 'This ticket panel is currently disabled.', ephemeral: true }); return; }
      if (!panel || !Array.isArray(panel.questions) || panel.questions.length < 1) {
        await interaction.reply({
          content: 'This panel is not loaded by the bot. Please ask an admin to publish the panel again.',
          ephemeral: true
        });
        return;
      }

      const formFields = Array.isArray(panel.form_fields) ? panel.form_fields : [];
      const modalFields = normalizeModalFields(formFields.length ? formFields : panel.questions.map((label, index) => ({
        id: `legacy${index}`, type: 'text', label, required: true, config: {}
      })));
      if (modalFields.length > 5) {
        await interaction.reply({
          content: 'This ticket form has more than five fields. Please ask an admin to edit it to five Discord-supported components and publish the panel again.',
          ephemeral: true
        });
        return;
      }
      const invalidNativeField = modalFields.some(field => {
        const type = String(field?.type || 'text');
        const options = cleanModalOptions(field, type === 'radio' || type === 'checkbox-group' ? 10 : 25);
        if ((type === 'select' || type === 'multi-select') && (options.length < 1 || options.length > 25)) return true;
        if (type === 'radio' && (options.length < 2 || options.length > 10)) return true;
        if (type === 'checkbox-group' && (options.length < 1 || options.length > 10)) return true;
        if (type === 'file' && Array.isArray(field?.config?.file_types) && field.config.file_types.some(value => !['image','video','audio'].includes(String(value).toLowerCase()) && !/^\.[a-z0-9]{1,10}$/i.test(String(value)))) return true;
        return false;
      });
      if (invalidNativeField) {
        await interaction.reply({
          content: 'This ticket form has an input configuration Discord cannot open. Please ask an admin to correct the field options and publish the panel again.',
          ephemeral: true
        });
        return;
      }

      const scheduleMessage = supportHoursMessage(panel);
      if (scheduleMessage) {
        await interaction.reply({ content: scheduleMessage, ephemeral: true });
        return;
      }
      const cooldownSeconds = Math.max(0, Number(panel.settings?.cooldown_seconds || 0));
      const cooldownKey = `${panelId}:${interaction.user.id}`;
      const lastOpened = ticketCooldowns.get(cooldownKey) || 0;
      const remaining = cooldownSeconds - Math.floor((Date.now() - lastOpened) / 1000);
      if (remaining > 0) {
        await interaction.reply({ content: `Please wait ${remaining} second(s) before opening another ticket.`, ephemeral: true });
        return;
      }
      const maxOpen = Math.max(0, Number(panel.settings?.max_open_tickets || 0));
      if (maxOpen > 0) {
        const channels = await interaction.guild.channels.fetch().catch(() => null);
        let openCount = 0;
        if (channels) for (const ch of channels.values()) {
          if (!ch || !ch.isTextBased() || !maybeTicketChannel(ch)) continue;
          const meta = await getTicketMeta(ch);
          if (meta && String(meta.user_id) === interaction.user.id && String(meta.panel_id) === String(panelId)) openCount++;
        }
        if (openCount >= maxOpen) {
          await interaction.reply({ content: `You already have ${openCount} open ticket(s) for this panel. Maximum allowed: ${maxOpen}.`, ephemeral: true });
          return;
        }
      }
      ticketCooldowns.set(cooldownKey, Date.now());

      const modal = new ModalBuilder()
        .setCustomId('dh_submit:' + panelId)
        .setTitle(String(panel.title || 'Support Ticket').slice(0, 45));

      modalFields.forEach((field, index) => addPanelModalField(modal, field, index));

      await interaction.showModal(modal);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('dh_claim:')) {
      const channel = interaction.channel;
      if (!channel?.isTextBased()) { await interaction.reply({ content: 'Ticket channel not found.', ephemeral: true }); return; }
      const meta = await getTicketMeta(channel);
      if (!meta) { await interaction.reply({ content: 'Ticket details could not be loaded. Please contact an administrator.', ephemeral: true }); return; }
      const roleIds = supportRoleIds(null, meta);
      const hasSupportRole = roleIds.some(id => interaction.member?.roles?.cache?.has(id));
      const canClaim = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) || hasSupportRole;
      if (!canClaim) { await interaction.reply({ content: 'Only assigned support team members can claim tickets.', ephemeral: true }); return; }
      const existing = String(meta.claimed_by || '');
      const canManageClaim = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels);
      const isUnclaim = existing === interaction.user.id || (Boolean(existing) && canManageClaim);
      if (existing && !isUnclaim) {
        await interaction.reply({ content: `This ticket is already claimed by <@${existing}>.`, ephemeral: true }); return;
      }
      try {
        const priorClaimMessageId = String(meta.claim_message_id || '');
        if (isUnclaim) {
          meta.status = 'open'; meta.claimed_by = ''; meta.claimed_name = ''; meta.claim_message_id = '';
        } else {
          const claimMessage = await channel.send({
            content: `🛠️ This ticket has been claimed by **${String(interaction.member?.displayName || interaction.user.globalName || interaction.user.username).replace(/[@<>]/g, '').slice(0, 80)}**.`,
            allowedMentions: { parse: [] }
          });
          meta.status = 'in_progress'; meta.claimed_by = interaction.user.id; meta.claimed_name = interaction.user.username; meta.claim_message_id = claimMessage.id;
        }
        const rows = interaction.message.components.map(row => {
          const nextRow = ActionRowBuilder.from(row);
          nextRow.setComponents(nextRow.components.map(component => {
            const button = ButtonBuilder.from(component);
            if (button.data.custom_id?.startsWith('dh_claim:')) {
              button.setLabel(isUnclaim ? 'Claim Ticket' : 'Unclaim Ticket');
              button.setEmoji(isUnclaim ? '🙋' : '✋');
              button.setStyle(isUnclaim ? ButtonStyle.Primary : ButtonStyle.Success);
            }
            return button;
          }));
          return nextRow;
        });
        const embeds = interaction.message.embeds.map((current, index) => {
          const embed = EmbedBuilder.from(current);
          return index === 0 ? embed.setFooter({ text: encodeTicketMeta(meta) }) : embed;
        });
        await interaction.update({ embeds, components: rows });
        ticketMetaCache.set(String(channel.id), meta);
        try {
          await saveToWebsite({
            action: 'ticket_status', status: meta.status, discord_channel_id: channel.id,
            claimed_by: meta.claimed_by, claimed_by_name: meta.claimed_name,
            guild_id: interaction.guildId, owner_discord_id: meta.owner_discord_id
          });
        } catch (error) {
          console.error('Ticket claim status could not be synced to the website:', error.message);
        }
        if (isUnclaim && priorClaimMessageId) {
          const claimMessage = await channel.messages.fetch(priorClaimMessageId).catch(() => null);
          if (claimMessage) await claimMessage.delete().catch(async error => {
            console.warn('Claim status message could not be removed:', error.message);
            await claimMessage.edit({ content: 'Ticket claim cleared.', allowedMentions: { parse: [] } }).catch(() => {});
          });
        }
        recordEvent(isUnclaim ? 'ticket_unclaimed' : 'ticket_claimed', interaction.guildId, interaction.user.id, interaction.user.username, 'ticket', channel.id, { ticket_creator_id: String(meta.user_id || ''), channel_name: channel.name, panel_title: meta.panel_title || '' });
      } catch (error) {
        console.error('Ticket claim toggle failed:', error.message);
        if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: 'Could not update the claim status. Check bot permissions.', ephemeral: true }).catch(() => {});
      }
      return;
    }

    if (interaction.isButton() && interaction.customId === 'dh_close_cancel') {
      await interaction.update({ content: 'Ticket close cancelled. The channel is still open.', embeds: [], components: [] });
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('dh_edit_reason:')) {
      const [ticketId, guildId, ownerId, messageId] = interaction.customId.slice('dh_edit_reason:'.length).split(':');
      if (!/^\d+$/.test(ticketId || '') || !/^\d{15,22}$/.test(guildId || '') || !/^\d{15,22}$/.test(ownerId || '') || !/^\d{15,22}$/.test(messageId || '') || interaction.guildId !== guildId) {
        await interaction.reply({ content: 'This transcript action is invalid.', ephemeral: true }); return;
      }
      const savedMeta = decodeTicketMeta(interaction.message?.embeds?.[0]?.footer?.text) || {};
      const roleIds = supportRoleIds(null, savedMeta);
      const canEditReason = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) || roleIds.some(id => interaction.member?.roles?.cache?.has(id));
      if (!canEditReason) { await interaction.reply({ content: 'Only the assigned support team can edit this close reason.', ephemeral: true }); return; }
      const modal = new ModalBuilder()
        .setCustomId(`dh_edit_reason_submit:${ticketId}:${guildId}:${ownerId}:${messageId}`)
        .setTitle('Edit Close Reason');
      const reasonInput = new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Close reason')
        .setStyle(TextInputStyle.Paragraph)
        .setMinLength(3)
        .setMaxLength(500)
        .setRequired(true);
      const shownReason = interaction.message?.embeds?.[0]?.fields?.find(field => field.name.includes('Close Reason'))?.value;
      const existingReason = String(savedMeta.close_reason || shownReason || '').slice(0, 500);
      if (existingReason) reasonInput.setValue(existingReason);
      modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('dh_edit_reason_submit:')) {
      const [ticketId, guildId, ownerId, messageId] = interaction.customId.slice('dh_edit_reason_submit:'.length).split(':');
      if (!/^\d+$/.test(ticketId || '') || !/^\d{15,22}$/.test(guildId || '') || !/^\d{15,22}$/.test(ownerId || '') || !/^\d{15,22}$/.test(messageId || '') || interaction.guildId !== guildId) {
        await interaction.reply({ content: 'This transcript action is invalid.', ephemeral: true }); return;
      }
      const submittedMeta = decodeTicketMeta(interaction.message?.embeds?.[0]?.footer?.text) || {};
      const roleIds = supportRoleIds(null, submittedMeta);
      const canEditReason = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) || roleIds.some(id => interaction.member?.roles?.cache?.has(id));
      if (!canEditReason) { await interaction.reply({ content: 'Only the assigned support team can edit this close reason.', ephemeral: true }); return; }
      const reason = String(interaction.fields.getTextInputValue('reason') || '').trim().slice(0, 500);
      if (reason.length < 3) { await interaction.reply({ content: 'Please enter a close reason with at least 3 characters.', ephemeral: true }); return; }
      await interaction.deferReply({ ephemeral: true });
      try {
        await saveToWebsite({
          action: 'ticket_reason_update', ticket_id: Number(ticketId), guild_id: guildId,
          owner_discord_id: ownerId, close_reason: reason,
          actor_id: interaction.user.id,
          actor_name: interaction.member?.displayName || interaction.user.username
        });
        const summaryChannel = await interaction.guild.channels.fetch(interaction.channelId).catch(() => null);
        const summaryMessage = interaction.message || await summaryChannel?.messages.fetch(messageId).catch(() => null);
        if (summaryMessage?.embeds?.[0]) {
          const current = summaryMessage.embeds[0];
          const updatedFields = current.fields.map(field =>
            field.name.includes('Close Reason') ? { ...field, value: reason.slice(0, 1024) } : field
          );
          const oldMeta = decodeTicketMeta(current.footer?.text) || {};
          const updatedEmbed = EmbedBuilder.from(current)
            .setFields(updatedFields)
            .setFooter({ text: encodeTicketMeta({ ...oldMeta, close_reason: reason }) });
          await summaryMessage.edit({ embeds: [updatedEmbed] }).catch(error => console.warn('Transcript summary reason display update failed:', error.message));
        }
        await interaction.editReply('Close reason updated in the transcript and Dibiaa Hub.');
      } catch (error) {
        console.error('Ticket close reason update failed:', error.message);
        await interaction.editReply('Could not update the close reason. Check the website API and try again.');
      }
      return;
    }

    if (interaction.isButton() && (interaction.customId.startsWith('dh_close:') || interaction.customId.startsWith('dh_close_reason:'))) {
      const channel = interaction.channel;
      if (!channel?.isTextBased() || !interaction.guild) {
        await interaction.reply({ content: 'Ticket channel not found.', ephemeral: true }); return;
      }
      const meta = await getTicketMeta(channel, interaction.message);
      if (!meta) { await interaction.reply({ content: 'Ticket details could not be recovered from channel history. Check the bot’s Read Message History permission; the channel was not changed.', ephemeral: true }); return; }
      const roleIds = supportRoleIds(null, meta);
      const isSupport = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) || roleIds.some(id => interaction.member?.roles?.cache?.has(id));
      if (!isSupport && (interaction.user.id !== String(meta.user_id || '') || !ticketOwnerMayClose(meta))) {
        await interaction.reply({ content: closeDeniedMessage(meta), ephemeral: true }); return;
      }

      if (interaction.customId.startsWith('dh_close_reason:')) {
        const modal = new ModalBuilder()
          .setCustomId('dh_close_reason_submit:' + channel.id + ':' + interaction.message.id)
          .setTitle('Close Ticket With Reason');
        const reasonInput = new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason for closing')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('Enter a short close reason…')
          .setMinLength(3)
          .setMaxLength(500)
          .setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
        await interaction.showModal(modal);
        return;
      }

      const confirmation = new EmbedBuilder()
        .setColor(0x3acb84)
        .setTitle('Close Confirmation')
        .setDescription(`Please confirm that you want to close **#${channel.name}**. The ticket conversation will be saved first.`)
        .setFooter({ text: `Requested by ${interaction.member?.displayName || interaction.user.username}` });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('dh_confirm_close:' + channel.id + ':' + interaction.message.id).setLabel('Close').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('dh_close_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
      );
      await interaction.reply({ embeds: [confirmation], components: [row], ephemeral: true });
      return;
    }

    const isCloseCommand = interaction.isChatInputCommand() && interaction.commandName === closeCommand.name;
    if (isCloseCommand || (interaction.isButton() && interaction.customId.startsWith('dh_confirm_close:')) ||
        (interaction.isModalSubmit() && interaction.customId.startsWith('dh_close_reason_submit:'))) {
      const channel = interaction.channel;
      if (!channel || !channel.isTextBased() || !interaction.guild) {
        await interaction.reply({ content: 'Ticket channel not found.', ephemeral: true }); return;
      }
      if (isCloseCommand && !maybeTicketChannel(channel)) {
        await interaction.reply({ content: 'Use /close inside a ticket channel.', ephemeral: true }); return;
      }
      const messageId = isCloseCommand ? '' : String(interaction.customId.split(':')[2] || '');
      const metadataMessage = /^\d{15,22}$/.test(messageId)
        ? await channel.messages.fetch(messageId).catch(() => null)
        : null;
      const meta = await getTicketMeta(channel, metadataMessage);
      if (!meta) { await interaction.reply({ content: 'Ticket details could not be recovered from channel history. Check the bot’s Read Message History permission; the channel was not deleted.', ephemeral: true }); return; }
      const ownerId = String(meta.owner_discord_id || ''), ticketUser = String(meta.user_id || '');
      const roleIds = supportRoleIds(null, meta);
      const isSupport = interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) || roleIds.some(id => interaction.member?.roles?.cache?.has(id));
      const canClose = isSupport || (interaction.user.id === ticketUser && ticketOwnerMayClose(meta));
      if (!canClose) { await interaction.reply({ content: closeDeniedMessage(meta), ephemeral: true }); return; }
      if (!/^\d{15,22}$/.test(ownerId)) { await interaction.reply({ content: 'Workspace owner could not be verified. The channel was not deleted.', ephemeral: true }); return; }
      const submittedCloseReason = String(
        (isCloseCommand ? interaction.options.getString('reason') : interaction.isModalSubmit() ? interaction.fields.getTextInputValue('reason') : '') || ''
      ).trim().slice(0, 500);
      const closeReason = submittedCloseReason || 'No reason specified';
      if (closingTickets.has(channel.id)) { await interaction.reply({ content: 'This ticket is already being closed.', ephemeral: true }); return; }
      closingTickets.add(channel.id);
      try {
        await interaction.deferReply({ ephemeral: true });
        const { messages: collected, complete } = await ticketArchive.collectMessages(channel);
        if (!complete) {
          await interaction.editReply('This ticket is too long to save completely, so it was not closed. Export the conversation first, then delete the channel manually.');
          return;
        }
        // The panel's current transcript channel is used when the ticket was opened before one was set.
        const transcriptChannelId = String(meta.transcript_channel_id || panelCache.get(String(meta.panel_id || ''))?.settings?.transcript_channel_id || '');
        let transcriptChannel = /^\d{15,22}$/.test(transcriptChannelId)
          ? await interaction.guild.channels.fetch(transcriptChannelId).catch(() => null) : null;
        if (!transcriptChannel?.isTextBased() || transcriptChannel.id === channel.id) transcriptChannel = null;
        // Copy every file out of the ticket channel, then pick up anything posted meanwhile.
        const copiedUrls = new Map(), uncopied = [];
        let fresh = collected.slice();
        for (let pass = 0; pass < 5; pass++) {
          uncopied.push(...await ticketArchive.copyAttachments({ messages: fresh, destination: transcriptChannel, guild: interaction.guild, label: channel.name, copiedUrls }));
          fresh = collected.length ? await ticketArchive.collectMessagesAfter(channel, collected[collected.length - 1].id) : [];
          if (!fresh.length) break;
          collected.push(...fresh);
        }
        const keepChannel = uncopied.length > 0 || fresh.length > 0;
        const messages = collected.map(m => ticketArchive.serializeMessage(m, copiedUrls));
        const alreadyClosed = meta.status === 'closed';
        const closedBy = interaction.user.username;
        const openedAt = channel.createdAt?.toISOString() || new Date(channel.createdTimestamp).toISOString();
        const statusBeforeClose = meta.status === 'in_progress' || meta.claimed_by ? 'in_progress' : 'open';
        meta.status = 'closed';
        meta.closed_at = new Date().toISOString();
        meta.close_by = interaction.user.id;
        meta.close_by_name = closedBy;
        meta.close_reason = closeReason;
        // Set only once every backup below has finished; the website may delete the channel when it is true.
        meta.archive_pending = false;
        ticketMetaCache.set(String(channel.id), meta);
        const botMessages = collected.filter(m => m.author.id === client.user.id && m.embeds.length);
        const firstBotMessage = botMessages.find(m => decodeTicketMeta(m.embeds[0].footer?.text)) || botMessages[0];
        const firstBotEmbed = firstBotMessage?.embeds?.[0];
        const detailsMessage = collected.find(m => m.author.id === client.user.id && m.embeds.some(embed => embed.title === 'Ticket Details'));
        const ticketDetailsEmbed = detailsMessage?.embeds?.find(embed => embed.title === 'Ticket Details');
        if (firstBotMessage && firstBotEmbed) {
          await firstBotMessage.edit({ embeds: [EmbedBuilder.from(firstBotEmbed).setFooter({ text: encodeTicketMeta(meta) })] })
            .catch(error => console.warn('Closed ticket status could not be saved to its Discord message:', error.message));
        }
        const snapshot = {
          action: 'ticket_snapshot', owner_discord_id: ownerId, guild_id: interaction.guildId,
          discord_channel_id: channel.id, discord_user_id: ticketUser, user_name: String(meta.user_name || ''),
          ticket_channel_name: String(channel.name || '').replace(/^closed-/, ''),
          title: String(meta.panel_title || firstBotEmbed?.title || channel.name), status: 'closed',
          claimed_by: String(meta.claimed_by || ''), claimed_by_name: String(meta.claimed_name || ''),
          close_by: interaction.user.id, close_by_name: closedBy, close_reason: closeReason, opened_at: openedAt,
          closed_at: meta.closed_at,
          description: String(meta.description || ticketDetailsEmbed?.description || ''),
          problem: String(meta.problem || problemFromDescription(ticketDetailsEmbed?.description)),
          panel_id: Number(meta.panel_id || 0), panel_title: String(meta.panel_title || ''),
          ticket_number: Number(meta.ticket_number || 0), messages
        };
        let databaseSaved = false, transcriptSent = false, dmBackupSent = false, ticketCode = '', ticketDbId = 0;
        try {
          const result = await saveToWebsite(snapshot);
          if (Number(result.messages_saved ?? messages.length) < messages.length) throw new Error('the website saved only part of the conversation');
          databaseSaved = true; ticketCode = String(result.ticket_code || ''); ticketDbId = Number(result.ticket_id || 0);
        } catch (error) { console.error('Ticket transcript database save failed; trying Discord transcript backup:', error.message); }
        const openedByLabel = ticketUser ? `<@${ticketUser}>` : String(meta.user_name || 'Discord member');
        const claimedByLabel = meta.claimed_by ? `<@${meta.claimed_by}>` : 'Not claimed';
        const openUnix = Math.floor(channel.createdTimestamp / 1000);
        const elapsedSeconds = Math.max(0, Math.floor((Date.now() - channel.createdTimestamp) / 1000));
        const elapsedLabel = elapsedSeconds >= 86400
          ? `${Math.floor(elapsedSeconds / 86400)}d ${Math.floor((elapsedSeconds % 86400) / 3600)}h`
          : elapsedSeconds >= 3600 ? `${Math.floor(elapsedSeconds / 3600)}h ${Math.floor((elapsedSeconds % 3600) / 60)}m`
            : `${Math.floor(elapsedSeconds / 60)}m`;
        const onlineTranscript = databaseSaved ? websiteTranscriptUrl(ticketDbId, interaction.guildId) : '';
        const summaryEmbed = new EmbedBuilder()
          .setColor(0x35c982)
          .setTitle('Ticket Closed')
          .setDescription(`Ticket #${meta.ticket_number || '—'} · #${channel.name}`)
          .addFields(
            { name: '🎫 Ticket ID', value: `#${meta.ticket_number || '—'}`, inline: true },
            { name: '✅ Opened By', value: openedByLabel, inline: true },
            { name: '🔒 Closed By', value: `<@${interaction.user.id}>`, inline: true },
            { name: '🕒 Open Time', value: `<t:${openUnix}:f>`, inline: true },
            { name: '🙋 Claimed By', value: claimedByLabel, inline: true },
            { name: '❔ Close Reason', value: closeReason.slice(0, 1024) || 'No reason specified', inline: false },
            { name: '⏱️ Duration', value: elapsedLabel, inline: true }
          )
          .setFooter({ text: encodeTicketMeta({ ...meta, close_reason: closeReason, ticket_code: ticketCode, database_ticket_id: ticketDbId }) })
          .setTimestamp();
        const makeSummaryComponents = (summaryMessageId = '', includeEdit = true) => {
          const buttons = [];
          if (onlineTranscript) buttons.push(new ButtonBuilder().setLabel('View Online Transcript').setStyle(ButtonStyle.Link).setURL(onlineTranscript));
          if (includeEdit && ticketDbId && summaryMessageId) {
            buttons.push(new ButtonBuilder()
              .setCustomId(`dh_edit_reason:${ticketDbId}:${interaction.guildId}:${ownerId}:${summaryMessageId}`)
              .setLabel('Edit Reason').setEmoji('✏️').setStyle(ButtonStyle.Secondary));
          }
          return buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [];
        };
        const transcriptText = `DIBIAA HUB TICKET TRANSCRIPT\nTicket: #${channel.name}\nTicket Number: #${meta.ticket_number || '—'}\nPanel: ${meta.panel_title || meta.panel_id}\nGuild: ${interaction.guild.name}\nOpened By: ${meta.user_name || ticketUser}\nOpened At: ${openedAt}\nClaimed By: ${meta.claimed_name || 'Not claimed'}\nClosed By: ${closedBy}\nClose Reason: ${closeReason}\nDuration: ${elapsedLabel}\n\n` +
          messages.map(m => `[${m.created_at}] ${m.author_name} (${m.author_id})\n${m.content}${m.attachments.length ? '\nAttachments: ' + m.attachments.map(a => `${a.name} (${copiedUrls.has(a.id) ? 'saved in the transcript channel' : 'still in the ticket channel'})`).join(', ') : ''}`).join('\n\n');
        const makeTranscriptFile = () => ticketArchive.textFile(transcriptText, `${channel.name}-transcript.txt`, interaction.guild);
        const makeSnapshotFile = () => ticketArchive.textFile(JSON.stringify(snapshot), `ticket-${meta.ticket_number || channel.id}-snapshot.json`, interaction.guild);
        if (transcriptChannel) {
          try {
            const postedSummary = await transcriptChannel.send({ embeds: [summaryEmbed], files: [makeTranscriptFile(), makeSnapshotFile()], components: makeSummaryComponents('', false) });
            if (ticketDbId) await postedSummary.edit({ components: makeSummaryComponents(postedSummary.id, true) }).catch(error => console.warn('Transcript action buttons could not be added:', error.message));
            transcriptSent = true;
          } catch (error) { console.error('Transcript channel delivery failed:', error.message); }
        }
        if (!transcriptSent && /^\d{15,22}$/.test(ticketUser)) {
          const dmComponents = onlineTranscript ? makeSummaryComponents('', false) : [];
          const recipients = [...new Set([ticketUser, interaction.user.id])];
          for (const recipientId of recipients) {
            try {
              const recipient = await client.users.fetch(recipientId);
              await recipient.send({ content: `Ticket **#${channel.name}** has been closed. Here is the summary and transcript.`, embeds: [summaryEmbed], components: dmComponents, files: [makeTranscriptFile(), makeSnapshotFile()] });
              dmBackupSent = true;
              break;
            } catch (error) { console.error('Ticket transcript DM backup failed:', error.message); }
          }
        }
        if (!databaseSaved && !transcriptSent && !dmBackupSent) {
          meta.status = statusBeforeClose;
          meta.archive_pending = false;
          meta.closed_at = '';
          meta.close_by = '';
          meta.close_by_name = '';
          meta.close_reason = '';
          await setTicketMeta(channel, meta, firstBotMessage).catch(() => {});
          await interaction.editReply('Ticket transcript could not be backed up to the website, transcript channel, or ticket owner DM. The channel has been kept to prevent data loss. Configure a transcript channel and check the website API/database.');
          return;
        }
        if (!alreadyClosed) recordEvent('ticket_closed', interaction.guildId, interaction.user.id, closedBy, 'ticket', channel.id, { owner_discord_id: ownerId, panel_id: meta.panel_id, ticket_creator_id: String(meta.user_id || ''), channel_name: channel.name, panel_title: meta.panel_title || '' });
        const backupText = databaseSaved ? 'transcript saved to Dibiaa Hub' : transcriptSent ? 'transcript sent to the configured transcript channel' : 'transcript sent to the ticket owner';
        if (!keepChannel) {
          meta.archive_pending = true;
          await setTicketMeta(channel, meta, firstBotMessage).catch(error => console.warn('Closed ticket metadata could not be updated:', error.message));
        }
        try {
          if (keepChannel) throw new Error('kept because some files or late messages are not backed up');
          await channel.delete('Ticket closed; transcript backup completed');
          ticketMetaCache.delete(String(channel.id));
          await interaction.editReply(`Ticket closed successfully. ${ticketCode ? `Reference: ${ticketCode}. ` : ''}Channel deleted and ${backupText}.`);
        } catch (deleteError) {
          console.error('Closed ticket channel was not deleted:', deleteError.message);
          let renamed = false, locked = false;
          try {
            const closedName = `closed-${channel.name.replace(/^(closed-)+/i, '')}`.slice(0, 100);
            if (channel.name !== closedName) await channel.setName(closedName, 'Ticket closed; transcript backup completed');
            renamed = true;
          } catch (renameError) { console.error('Could not rename closed ticket channel:', renameError.message); }
          try {
            if (/^\d{15,22}$/.test(ticketUser)) await channel.permissionOverwrites.edit(ticketUser, { SendMessages: false });
            locked = true;
          } catch (permissionError) { console.error('Could not lock closed ticket channel:', permissionError.message); }
          if (keepChannel) {
            const names = uncopied.slice(0, 5).map(file => `• ${file.name}: ${file.reason}`).join('\n');
            const detail = uncopied.length
              ? `${uncopied.length} file(s) could not be copied:\n${names}\n\n${transcriptChannel ? 'Save those files yourself, then delete the channel.' : 'Set a transcript channel for this panel and publish it, then close the ticket again.'}`
              : 'New messages kept arriving while the ticket was closing. Close it again.';
            await interaction.editReply(`Ticket closed and ${backupText}, but the channel was ${locked ? 'locked and ' : ''}kept so nothing is lost. ${detail}`.slice(0, 1900));
          } else if (locked) {
            ticketMetaCache.delete(String(channel.id));
            await channel.send('This ticket is closed. Its transcript has been backed up; contact support if you need to reopen it.').catch(() => {});
            await interaction.editReply(`Ticket closed and archived. ${ticketCode ? `Reference: ${ticketCode}. ` : ''}${backupText}. The bot could not delete the channel, so it was ${renamed ? 'renamed and ' : ''}locked instead.`);
          } else {
            await interaction.editReply(`The transcript is safely backed up (${backupText}), but the bot could not delete or lock this channel. Grant it Manage Channels and Manage Permissions so it can finish closing the ticket.`);
          }
        }
      } catch (error) {
        console.error('Ticket close operation failed:', error.message);
        await interaction.editReply('Ticket close failed before a safe transcript backup was confirmed. The channel has been kept so the conversation is not lost. Check bot Manage Channels permission and the transcript destination.');
      } finally {
        closingTickets.delete(channel.id);
      }
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('dh_submit:')) {
      const panelId = interaction.customId.slice('dh_submit:'.length);
      const panel = panelCache.get(panelId);

      if (!panel) {
        await interaction.reply({
          content: 'This panel is no longer loaded. Please ask an admin to publish it again.',
          ephemeral: true
        });
        return;
      }

      const rawFormFields = Array.isArray(panel.form_fields) && panel.form_fields.length
        ? panel.form_fields
        : panel.questions.map((label, index) => ({ id: `legacy${index}`, type: 'text', label, required: true, config: {} }));
      const formFields = normalizeModalFields(rawFormFields);
      if (formFields.length > 5) {
        await interaction.reply({
          content: 'This ticket form has more than five fields. Please ask an admin to edit it to five Discord-supported components.',
          ephemeral: true
        });
        return;
      }
      const description = formFields
        .map((field, index) => modalFieldAnswer(interaction, field, index))
        .filter(Boolean)
        .map(({ label, answer }) => `**${label}**\n${answer}`)
        .join('\n\n')
        .slice(0, 3900);
      const uploadedFiles = modalUploadedFiles(interaction, formFields);

      await interaction.deferReply({ ephemeral: true });

      let ticketChannel;
      try {
        ticketChannel = await createPrivateTicketChannel(interaction, panel, description);
      } catch (error) {
        console.error('Ticket channel creation failed:', error.message);
        await interaction.editReply(
          'Ticket channel create nahi ho paya. Bot ko Manage Channels permission aur category/role settings check karvao.'
        );
        return;
      }

      for (const file of uploadedFiles) {
        try {
          await ticketChannel.send({
            content: `Form upload: ${file.name}`,
            files: [file],
            allowedMentions: { parse: [] }
          });
        } catch (error) {
          console.error(`Could not copy submitted form upload ${file.name} to the ticket:`, error.message);
          await ticketChannel.send(`The form received “${file.name}”, but Discord did not allow the bot to copy it into this ticket.`).catch(() => {});
        }
      }

      // Best-effort website DB sync. InfinityFree's free-hosting security challenge
      // blocks server-to-server API calls, so Discord ticket creation must not fail
      // just because the website API is unreachable.
      let databaseSaved = false;
      try {
        await saveToWebsite({
          action: 'ticket_create',
          title: String(panel.title || 'Support Ticket'),
          panel_id: Number(panel.id), panel_title: String(panel.title || ''),
          ticket_number: Number(ticketMetaCache.get(String(ticketChannel.id))?.ticket_number || 0),
          ticket_channel_name: String(ticketChannel.name || ''),
          description,
          problem: String(ticketMetaCache.get(String(ticketChannel.id))?.problem || ''),
          discord_user_id: interaction.user.id,
          user_name: interaction.user.username,
          discord_channel_id: ticketChannel.id,
          guild_id: interaction.guildId,
          owner_discord_id: panel.owner_discord_id
        });
        databaseSaved = true;
      } catch (error) {
        console.error('Ticket created in Discord, but website DB sync failed:', error.message);
      }

      const syncMessage = databaseSaved
        ? 'Ticket channel create ho gaya aur website database mein save bhi ho gaya.'
        : 'Ticket channel create ho gaya. Note: InfinityFree security protection ki wajah se website database sync nahi hua; ticket channel Discord mein available hai.';

      await interaction.editReply(`${syncMessage}\nChannel: <#${ticketChannel.id}>`);
      setTimeout(() => interaction.deleteReply().catch(() => {}), 12000).unref?.();
      return;
    }
  } catch (error) {
    console.error('Interaction error:', error.message);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: 'Something went wrong. Please try again or contact an admin.',
        ephemeral: true
      }).catch(() => {});
    }
  }
});

client.on('guildMemberAdd', async member => {
  await dispatchMessageAutomations('member_join', member.guild.id, member.id, member.displayName || member.user.username, member.id, { member_id:member.id, member_name:member.displayName || member.user.username });
});

client.on('guildMemberUpdate', async (oldMember, newMember) => {
  const added = [...newMember.roles.cache.keys()].filter(roleId => !oldMember.roles.cache.has(roleId));
  for (const roleId of added) await dispatchMessageAutomations('member_role_add', newMember.guild.id, newMember.id, newMember.displayName || newMember.user.username, newMember.id, { role_id:roleId, member_id:newMember.id, member_name:newMember.displayName || newMember.user.username });
});

client.on('guildMemberRemove', async member => {
  try {
    const channels = await member.guild.channels.fetch();
    for (const channel of channels.values()) {
      if (!channel || !channel.isTextBased() || !maybeTicketChannel(channel)) continue;
      const meta = await getTicketMeta(channel);
      const userId = String(meta?.user_id || ''), panelId = String(meta?.panel_id || '');
      if (userId !== member.id || !panelId) continue;
      const panel = panelCache.get(panelId);
      if (!(meta.close_on_user_leave || panel?.settings?.close_on_user_leave)) continue;
      await channel.setName(('closed-' + channel.name).slice(0, 100), 'Ticket creator left the server; auto-closed by panel settings').catch(() => {});
      await channel.permissionOverwrites.edit(member.id, { SendMessages: false }).catch(() => {});
      await channel.send('Ticket auto-closed because the ticket creator left this server.');
    }
  } catch (error) {
    console.error('Auto-close on member leave failed:', error.message);
  }
});

client.once('clientReady', () => {
  console.log(`Dibiaa Hub bot online as ${client.user.tag}`);
  client.application.commands.create(closeCommand).catch(error => console.error('Could not register /close:', error.message));
  loadScheduledMessageStore().then(() => pollScheduledMessages()).catch(error => console.error('Scheduled-message startup failed:', error.message));
  setInterval(() => pollScheduledMessages().catch(() => {}), 60_000).unref?.();
});

const port = Number(process.env.PORT || 3000);
app.listen(port, '0.0.0.0', () => {
  console.log('Bot API listening on port ' + port);
});

if (!token) {
  console.error('DISCORD_TOKEN is missing');
} else {
  client.login(token).catch(error => {
    console.error('Discord bot login failed:', error.message);
  });
}
