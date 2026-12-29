
const express = require("express");
const path = require("path");

const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  Events
} = require("discord.js");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

const {
  DISCORD_TOKEN,
  DISCORD_WEBHOOK_URL,
  DISCORD_CHANNEL_ID,
  PANEL_PASSWORD,
  STAFF_ROLE_ID,
  CIVILIAN_ROLE_ID,
  SESSION_PING_ROLE_ID,
  ERLC_SERVER_KEY
} = process.env;

// Discord bot
const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// Session information
let sessionActive = false;
let voteActive = false;
let voteMessage = null;

let startMessageId = null;
let liveCountTimer = null;

const voters = new Set();

// Check required variables
const requiredVariables = [
  "DISCORD_TOKEN",
  "DISCORD_WEBHOOK_URL",
  "DISCORD_CHANNEL_ID",
  "PANEL_PASSWORD",
  "STAFF_ROLE_ID",
  "CIVILIAN_ROLE_ID",
  "SESSION_PING_ROLE_ID",
  "ERLC_SERVER_KEY"
];

for (const variable of requiredVariables) {
  if (!process.env[variable]) {
    console.error(`Missing Railway variable: ${variable}`);
  }
}

// Role mentions
function rolePing(...roleIds) {
  return roleIds
    .filter(Boolean)
    .map(id => `<@&${id}>`)
    .join(" ");
}

// Password protection
function authorized(req, res, next) {
  const password = req.headers["x-panel-password"];

  if (!password || password !== PANEL_PASSWORD) {
    return res.status(401).json({
      success: false,
      error: "Incorrect password."
    });
  }

  next();
}

// Fetch ER:LC players and staff
async function getServerPopulation() {
  const response = await fetch(
    "https://api.erlc.gg/v2/server?Players=true&Staff=true",
    {
      method: "GET",
      headers: {
        "server-key": ERLC_SERVER_KEY
      },
      signal: AbortSignal.timeout(10000)
    }
  );

  if (!response.ok) {
    throw new Error(`ER:LC API error: ${response.status}`);
  }

  const data = await response.json();

  if (!Array.isArray(data.Players)) {
    throw new Error("ER:LC did not return the player list.");
  }

  const players = data.Players;

  const normalPlayers = players.filter(player =>
    player.Permission === "Normal"
  );

  const moderators = players.filter(player =>
    player.Permission &&
    player.Permission !== "Normal"
  );

  return {
    players: normalPlayers.length,
    moderators: moderators.length
  };
}

// Build Discord population fields
function populationFields(population) {
  return [
    {
      name: "Players",
      value: String(population.players),
      inline: true
    },
    {
      name: "Moderators",
      value: String(population.moderators),
      inline: true
    }
  ];
}

// Send Discord announcement
async function announce(
  title,
  description,
  mentions = "",
  fields = []
) {
  const roleIds = [
    STAFF_ROLE_ID,
    CIVILIAN_ROLE_ID,
    SESSION_PING_ROLE_ID
  ].filter(Boolean);

  const webhookUrl = new URL(DISCORD_WEBHOOK_URL);
  webhookUrl.searchParams.set("wait", "true");

  const response = await fetch(webhookUrl.toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      username: "Sessions",
      content: mentions || undefined,
      embeds: [
        {
          title,
          description,
          color: 3447003,
          fields,
          timestamp: new Date().toISOString()
        }
      ],
      allowed_mentions: {
        parse: [],
        roles: roleIds,
        users: [...voters]
      }
    })
  });

  if (!response.ok) {
    throw new Error(
      `Discord webhook error: ${await response.text()}`
    );
  }

  return await response.json();
}

// Update the existing Discord session announcement
async function updateLiveCount() {
  if (!sessionActive || !startMessageId) {
    return;
  }

  try {
    const population = await getServerPopulation();

    const webhookUrl = new URL(DISCORD_WEBHOOK_URL);

    webhookUrl.pathname =
      webhookUrl.pathname.replace(/\/$/, "") +
      `/messages/${startMessageId}`;

    const response = await fetch(webhookUrl.toString(), {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        embeds: [
          {
            title: "Session has started, join up!",
            description:
              "For those who voted, please join or face moderation.",
            color: 3447003,
            fields: populationFields(population)
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(
        `Discord update failed: ${response.status} ${await response.text()}`
      );
    }

    console.log(
      `Live count updated: ${population.players} players, ${population.moderators} moderators`
    );

  } catch (error) {
    console.error("Live count error:", error.message);
  }
}

// Start live count updates
function startLiveCount() {
  stopLiveCount();

  liveCountTimer = setInterval(() => {
    updateLiveCount();
  }, 30000);

  console.log("Live player and moderator counts started.");
}

// Stop live count updates
function stopLiveCount() {
  if (liveCountTimer) {
    clearInterval(liveCountTimer);
    liveCountTimer = null;
  }

  console.log("Live count updates stopped.");
}

// Start Discord vote
async function startVote() {
  if (!client.isReady()) {
    throw new Error("Discord bot is not ready.");
  }

  if (voteActive) {
    throw new Error("A vote is already active.");
  }

  voters.clear();
  voteActive = true;

  const channel = await client.channels.fetch(DISCORD_CHANNEL_ID);

  if (!channel || !channel.isTextBased()) {
    voteActive = false;
    throw new Error("Discord channel could not be found.");
  }

  const embed = new EmbedBuilder()
    .setTitle("A session vote has started, please vote.")
    .setDescription(
      "For those who voted, you have to join when started."
    )
    .setColor(3447003)
    .addFields({
      name: "Votes",
      value: "0",
      inline: true
    })
    .setTimestamp();

  const button = new ButtonBuilder()
    .setCustomId("session_vote")
    .setLabel("Vote")
    .setStyle(ButtonStyle.Success);

  const row = new ActionRowBuilder().addComponents(button);

  const message = await channel.send({
    content: rolePing(CIVILIAN_ROLE_ID, SESSION_PING_ROLE_ID),
    embeds: [embed],
    components: [row],
    allowedMentions: {
      parse: [],
      roles: [
        CIVILIAN_ROLE_ID,
        SESSION_PING_ROLE_ID
      ].filter(Boolean)
    }
  });

  voteMessage = message;

  return message;
}

// Vote button interactions
client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isButton()) return;
  if (interaction.customId !== "session_vote") return;

  if (!voteActive) {
    return interaction.reply({
      content: "Voting is currently closed.",
      ephemeral: true
    });
  }

  const userId = interaction.user.id;
  let reply;

  if (voters.has(userId)) {
    voters.delete(userId);
    reply = "Your vote has been removed.";
  } else {
    voters.add(userId);
    reply = "Your vote has been recorded!";
  }

  await interaction.reply({
    content: reply,
    ephemeral: true
  });

  if (voteMessage) {
    const updatedEmbed = EmbedBuilder
      .from(voteMessage.embeds[0])
      .setFields({
        name: "Votes",
        value: String(voters.size),
        inline: true
      });

    await voteMessage.edit({
      embeds: [updatedEmbed]
    }).catch(console.error);
  }
});

// Bot ready
client.once(Events.ClientReady, readyClient => {
  console.log(`Discord bot online as ${readyClient.user.tag}`);
});

// Website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Website status
app.get("/api/status", (req, res) => {
  res.json({
    sessionActive,
    voteActive,
    votes: voters.size,
    botReady: client.isReady()
  });
});

// Start vote
app.post("/api/vote", authorized, async (req, res) => {
  try {
    await startVote();

    res.json({
      success: true,
      message: "Vote started."
    });
  } catch (error) {
    console.error("Vote error:", error);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Start session
app.post("/api/start", authorized, async (req, res) => {
  try {
    if (sessionActive) {
      return res.status(400).json({
        success: false,
        error: "A session is already active."
      });
    }

    stopLiveCount();

    let population = {
      players: 0,
      moderators: 0
    };

    try {
      population = await getServerPopulation();
    } catch (error) {
      console.error("Initial population error:", error.message);
    }

    const voterMentions = [...voters]
      .map(id => `<@${id}>`)
      .join(" ");

    const mentions = [
      rolePing(
        STAFF_ROLE_ID,
        CIVILIAN_ROLE_ID,
        SESSION_PING_ROLE_ID
      ),
      voterMentions
    ].filter(Boolean).join(" ");

    const message = await announce(
      "Session has started, join up!",
      "For those who voted, please join or face moderation.",
      mentions,
      populationFields(population)
    );

    startMessageId = message.id;

    sessionActive = true;
    voteActive = false;
    voters.clear();

    startLiveCount();

    res.json({
      success: true,
      message: "Session started. Live counts are active."
    });

  } catch (error) {
    console.error("Start session error:", error);

    sessionActive = false;
    stopLiveCount();

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Session full
app.post("/api/full", authorized, async (req, res) => {
  try {
    await announce(
      "Session is full!",
      "",
      rolePing(STAFF_ROLE_ID)
    );

    res.json({
      success: true,
      message: "Full announcement sent."
    });
  } catch (error) {
    console.error("Full announcement error:", error);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Low players
app.post("/api/low", authorized, async (req, res) => {
  try {
    await announce(
      "Low server, please join the server.",
      "The session has a low player count, join up!",
      rolePing(CIVILIAN_ROLE_ID, SESSION_PING_ROLE_ID)
    );

    res.json({
      success: true,
      message: "Low player announcement sent."
    });
  } catch (error) {
    console.error("Low player announcement error:", error);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// End session
app.post("/api/end", authorized, async (req, res) => {
  try {
    await announce(
      "Session has ended.",
      "Do not join while a session is not active.",
      rolePing(STAFF_ROLE_ID)
    );

    sessionActive = false;
    voteActive = false;
    voters.clear();

    stopLiveCount();

    if (voteMessage) {
      const disabledButton = new ButtonBuilder()
        .setCustomId("session_vote")
        .setLabel("Voting closed")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true);

      const row = new ActionRowBuilder()
        .addComponents(disabledButton);

      await voteMessage.edit({
        components: [row]
      }).catch(console.error);

      voteMessage = null;
    }

    startMessageId = null;

    res.json({
      success: true,
      message: "Session ended. Live counts stopped."
    });

  } catch (error) {
    console.error("End session error:", error);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Start website
app.listen(PORT, () => {
  console.log(`WARP Session Panel running on port ${PORT}`);
});

// Start Discord bot
client.login(DISCORD_TOKEN).catch(error => {
  console.error("Discord bot login failed:", error);
});
