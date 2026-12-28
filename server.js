
require("dotenv").config();

const express = require("express");
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events
} = require("discord.js");

const app = express();
app.use(express.json());
app.use(express.static("public"));

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

const PORT = process.env.PORT || 3000;

const votes = new Set();
let sessionActive = false;
let voteMessageId = null;
let playerData = { current: null, max: null };

const titles = {
  start: "Session has started, join up!",
  vote: "A session vote has started, please vote.",
  full: "Session is full!",
  low: "Low server, please join the server.",
  end: "Session has ended."
};

const messages = {
  start: "For those who voted, please join or face moderation.",
  vote: "For those who voted, you have to join when started.",
  full: "Session is full!",
  low: "The session has a low player count, join up!",
  end: "Do not join while a session is not active."
};

function getPings(type) {
  const staff = process.env.ROLE_STAFF_ID;
  const civilian = process.env.ROLE_CIVILIAN_ID;
  const session = process.env.ROLE_SESSION_ID;

  const roles = {
    start: [staff, civilian, session],
    vote: [civilian, session],
    full: [staff],
    low: [civilian, session],
    end: [staff]
  };

  return roles[type].filter(Boolean).map(id => `<@&${id}>`).join(" ");
}

function makeEmbed(type) {
  return new EmbedBuilder()
    .setColor(0x00BFFF)
    .setTitle(titles[type])
    .setDescription(messages[type])
    .setFooter({
      text: "Western Australia Roleplay | Sessions"
    })
    .setTimestamp();
}

async function sendAnnouncement(type) {
  const webhook = process.env.DISCORD_WEBHOOK_URL;

  const voterMentions = type === "start"
    ? [...votes].map(id => `<@${id}>`).join(" ")
    : "";

  const content = [
    getPings(type),
    voterMentions
  ].filter(Boolean).join(" ");

  const payload = {
    username: "Sessions",
    avatar_url: `${process.env.APP_URL}/logo.png`,
    content,
    embeds: [makeEmbed(type).toJSON()],
    allowed_mentions: {
      parse: [],
      roles: [
        process.env.ROLE_STAFF_ID,
        process.env.ROLE_CIVILIAN_ID,
        process.env.ROLE_SESSION_ID
      ].filter(Boolean),
      users: type === "start" ? [...votes] : []
    }
  };

  const response = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error("Discord announcement failed.");
  }
}

async function getPlayers() {
  if (!process.env.ERLC_API_KEY) return;

  const response = await fetch(
    process.env.ERLC_API_URL ||
    "https://api.policeroleplay.community/v1/server",
    {
      headers: {
        "server-key": process.env.ERLC_API_KEY
      }
    }
  );

  if (!response.ok) {
    throw new Error("ER:LC API error: " + response.status);
  }

  const data = await response.json();

  playerData = {
    current: data.CurrentPlayers,
    max: data.MaxPlayers
  };
}

app.get("/api/status", async (req, res) => {
  try {
    await getPlayers();
  } catch (error) {
    console.error(error.message);
  }

  res.json({
    active: sessionActive,
    votes: votes.size,
    players: playerData
  });
});

function authenticate(req, res, next) {
  const password = req.headers["x-panel-password"];

  if (
    !process.env.PANEL_PASSWORD ||
    password !== process.env.PANEL_PASSWORD
  ) {
    return res.status(401).json({
      error: "Unauthorised."
    });
  }

  next();
}

app.post("/api/action/:action", authenticate, async (req, res) => {
  const action = req.params.action;

  try {
    if (action === "vote") {
      votes.clear();

      const channel = await client.channels.fetch(
        process.env.SESSION_CHANNEL_ID
      );

      const button = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("warp_vote")
          .setLabel("Vote")
          .setStyle(ButtonStyle.Primary)
      );

      const message = await channel.send({
        embeds: [makeEmbed("vote")],
        content: getPings("vote"),
        components: [button],
        allowedMentions: {
          roles: [
            process.env.ROLE_CIVILIAN_ID,
            process.env.ROLE_SESSION_ID
          ].filter(Boolean)
        }
      });

      voteMessageId = message.id;

    } else if (action === "start") {
      sessionActive = true;
      await sendAnnouncement("start");

    } else if (action === "end") {
      sessionActive = false;
      await sendAnnouncement("end");

    } else if (action === "full") {
      await sendAnnouncement("full");

    } else if (action === "low") {
      await sendAnnouncement("low");

    } else {
      return res.status(400).json({
        error: "Unknown action."
      });
    }

    res.json({
      success: true,
      active: sessionActive,
      votes: votes.size
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: error.message
    });
  }
});

client.on(Events.InteractionCreate, async interaction => {
  if (
    !interaction.isButton() ||
    interaction.customId !== "warp_vote"
  ) return;

  if (votes.has(interaction.user.id)) {
    votes.delete(interaction.user.id);
  } else {
    votes.add(interaction.user.id);
  }

  await interaction.reply({
    content: votes.has(interaction.user.id)
      ? "Your vote has been recorded!"
      : "Your vote has been removed!",
    ephemeral: true
  });

  try {
    if (voteMessageId) {
      const channel = await client.channels.fetch(
        process.env.SESSION_CHANNEL_ID
      );

      const message = await channel.messages.fetch(voteMessageId);

      const updatedEmbed = EmbedBuilder.from(
        makeEmbed("vote")
      ).addFields({
        name: "Votes",
        value: String(votes.size),
        inline: true
      });

      await message.edit({
        embeds: [updatedEmbed]
      });
    }
  } catch (error) {
    console.error(error);
  }
});

app.get("/health", (req, res) => {
  res.send("WARP Sessions Online");
});

app.listen(PORT, () => {
  console.log("WARP Sessions website is running!");
});

client.once(Events.ClientReady, bot => {
  console.log(`Sessions bot online as ${bot.user.tag}`);
});

client.login(process.env.DISCORD_TOKEN);
