
const express = require("express");
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require("discord.js");

const app = express();
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;

const {
  DISCORD_TOKEN,
  DISCORD_WEBHOOK_URL,
  DISCORD_CHANNEL_ID,
  PANEL_PASSWORD,
  STAFF_ROLE_ID,
  CIVILIAN_ROLE_ID,
  SESSION_PING_ROLE_ID
} = process.env;

let voters = new Set();
let voteMessage = null;
let voteActive = false;
let sessionActive = false;

function rolePing(...ids) {
  return ids.filter(Boolean).map(id => `<@&${id}>`).join(" ");
}

function authorized(req, res, next) {
  const password = req.headers["x-panel-password"];

  if (!PANEL_PASSWORD || password !== PANEL_PASSWORD) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  next();
}

async function announce(title, description, mentions = "") {
  if (!DISCORD_WEBHOOK_URL) {
    throw new Error("Missing Discord webhook URL");
  }

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(0x00bfff)
    .setTimestamp();

  const response = await fetch(DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: mentions || undefined,
      embeds: [embed.toJSON()],
      allowed_mentions: { parse: [], roles: [
        STAFF_ROLE_ID,
        CIVILIAN_ROLE_ID,
        SESSION_PING_ROLE_ID
      ].filter(Boolean) }
    })
  });

  if (!response.ok) {
    throw new Error("Discord announcement failed");
  }
}

async function startVote() {
  if (!client.isReady()) throw new Error("Discord bot is not ready");
  if (!DISCORD_CHANNEL_ID) throw new Error("Missing channel ID");

  voters.clear();
  voteActive = true;

  const channel = await client.channels.fetch(DISCORD_CHANNEL_ID);

  const embed = new EmbedBuilder()
    .setTitle("A session vote has started, please vote.")
    .setDescription("For those who voted, you have to join when started.")
    .setColor(0x00bfff)
    .addFields({ name: "Votes", value: "0", inline: true });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("session_vote")
      .setLabel("Vote")
      .setStyle(ButtonStyle.Success)
  );

  voteMessage = await channel.send({
    content: rolePing(CIVILIAN_ROLE_ID, SESSION_PING_ROLE_ID),
    embeds: [embed],
    components: [row],
    allowedMentions: { roles: [CIVILIAN_ROLE_ID, SESSION_PING_ROLE_ID].filter(Boolean) }
  });
}

client.on("interactionCreate", async interaction => {
  if (!interaction.isButton() || interaction.customId !== "session_vote") return;

  if (!voteActive) {
    return interaction.reply({
      content: "Voting is closed.",
      ephemeral: true
    });
  }

  const userId = interaction.user.id;

  if (voters.has(userId)) {
    voters.delete(userId);
    await interaction.reply({ content: "Your vote has been removed.", ephemeral: true });
  } else {
    voters.add(userId);
    await interaction.reply({ content: "Your vote has been counted!", ephemeral: true });
  }

  if (voteMessage) {
    const embed = EmbedBuilder.from(voteMessage.embeds[0])
      .setFields({ name: "Votes", value: String(voters.size), inline: true });

    await voteMessage.edit({ embeds: [embed] });
  }
});

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/index.html");
});

app.get("/api/status", authorized, (req, res) => {
  res.json({
    sessionActive,
    voteActive,
    votes: voters.size,
    botReady: client.isReady()
  });
});

app.post("/api/vote", authorized, async (req, res) => {
  try {
    await startVote();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/start", authorized, async (req, res) => {
  try {
    voteActive = false;
    sessionActive = true;

    const voterMentions = [...voters].map(id => `<@${id}>`).join(" ");

    await announce(
      "Session has started, join up!",
      "For those who voted, please join or face moderation.",
      [rolePing(STAFF_ROLE_ID, CIVILIAN_ROLE_ID, SESSION_PING_ROLE_ID), voterMentions]
        .filter(Boolean).join(" ")
    );

    voters.clear();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/full", authorized, async (req, res) => {
  try {
    await announce(
      "Session is full!",
      "The session is currently full.",
      rolePing(STAFF_ROLE_ID)
    );
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/low", authorized, async (req, res) => {
  try {
    await announce(
      "Low server, please join the server.",
      "The session has a low player count, join up!",
      rolePing(CIVILIAN_ROLE_ID, SESSION_PING_ROLE_ID)
    );
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/end", authorized, async (req, res) => {
  try {
    sessionActive = false;
    voteActive = false;

    await announce(
      "Session has ended.",
      "Do not join while a session is not active.",
      rolePing(STAFF_ROLE_ID)
    );

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

client.once("ready", () => {
  console.log(`Discord bot online as ${client.user.tag}`);
});

client.login(DISCORD_TOKEN).catch(error => {
  console.error("Discord bot login failed:", error);
});

app.listen(PORT, () => {
  console.log(`WARP panel running on port ${PORT}`);
});
