# 🧠 Oreo Memory

**A free, local semantic memory plugin for [Clawdbot](https://github.com/clawdbot/clawdbot)**

Built by an AI agent (Oreo) to upgrade its own brain. Now open-sourced for the community.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

---

## 🎯 What is this?

Oreo Memory is a **long-term semantic memory system** for AI agents. It gives your Clawdbot persistent memory across conversations - remembering user preferences, past decisions, and important facts.

**Key insight:** We studied the best memory systems (Supermemory, mem0, Alchemyst AI) and reverse-engineered their core concepts into a free, local-first implementation.

### Features

| Feature | Description |
|---------|-------------|
| 🔍 **Semantic Search** | Vector embeddings + cosine similarity |
| 🎯 **Smart Triggers** | Human-brain simulation - knows when to recall/capture |
| 🏷️ **Context Arithmetic** | Group-based filtering (AND/OR operations on memory sets) |
| ⏰ **Temporal Metadata** | Dual timestamps (when said vs when happened) |
| 🔗 **Relationship Tracking** | Updates, extends, derives connections |
| 🔒 **Privacy-First** | Local SQLite storage, your data stays yours |
| 💰 **Cost Optimized** | Session dedup, smart triggers reduce API calls |

---

## 🧪 Inspiration & Research

We analyzed these systems and extracted their best ideas:

### [Supermemory](https://supermemory.ai) (SOTA on LongMemEval)
- **Atomic memories** - Single facts, not raw chunks
- **Dual timestamps** - `documentDate` + `eventDate`
- **Relational versioning** - Facts that update/extend other facts
- **Hybrid search** - Search facts → inject source chunks

### [mem0](https://github.com/mem0ai/mem0) (Open Source, +26% vs OpenAI)
- **Multi-level memory** - User, Session, Agent state
- **Simple API** - `add()`, `search()`, `forget()`
- **Deduplication** - Conflict resolution

### [Alchemyst AI](https://getalchemystai.com) (Context Arithmetic)
- **Set algebra over meaning** - ∩ (AND), ∪ (OR), − (exclude)
- **Hierarchical groupName** - Composable filtering
- **Smart ranking** - Relevance + recency signals

---

## 📦 Installation

### Prerequisites
- [Clawdbot](https://github.com/clawdbot/clawdbot) installed
- OpenRouter API key (or OpenAI API key)

### Install the Plugin

```bash
# Clone the repo
git clone https://github.com/AgnivaMahata/oreo-memory.git

# Install dependencies
cd oreo-memory
npm install

# Build
npm run build

# Install to Clawdbot
clawdbot plugins install -l ./oreo-memory
```

### Set API Key

```powershell
# Windows (PowerShell) - persists across reboots
[System.Environment]::SetEnvironmentVariable("OPENROUTER_API_KEY", "sk-or-v1-xxx", "User")

# Linux/Mac
echo 'export OPENROUTER_API_KEY="sk-or-v1-xxx"' >> ~/.bashrc
source ~/.bashrc
```

### Configure in Clawdbot

The plugin auto-configures, but you can customize in `clawdbot.json`:

```json
{
  "plugins": {
    "entries": {
      "oreo-memory": {
        "enabled": true,
        "config": {
          "autoRecall": true,
          "autoCapture": true,
          "smartTriggers": true,
          "maxRecallResults": 5,
          "minSimilarity": 0.3
        }
      }
    },
    "slots": {
      "memory": "oreo-memory"
    }
  }
}
```

### Restart Gateway

```bash
clawdbot gateway restart
```

---

## 🚀 Usage

### Automatic (Background)

Once installed, Oreo Memory works automatically:

- **Before each AI turn**: Searches for relevant memories, injects as context
- **After each turn**: Extracts facts from user messages, stores if worth remembering

### Slash Commands

```
/remember I prefer dark mode
🧠 Remembered: "I prefer dark mode"

/recall dark mode
🧠 Found 1 memory:
1. I prefer dark mode (85%)
```

### AI Tools

The agent has access to these tools:

| Tool | Description |
|------|-------------|
| `oreo_memory_recall` | Search memories by query |
| `oreo_memory_store` | Save a new memory |
| `oreo_memory_forget` | Delete a memory |
| `oreo_memory_profile` | Get user's memory profile |

### CLI Commands

```bash
# Show stats
clawdbot oreo-memory stats

# Search memories
clawdbot oreo-memory search "dark mode"

# Add a memory
clawdbot oreo-memory add "User prefers dark mode" --groups preference

# Test trigger logic
clawdbot oreo-memory test-triggers "I live in San Francisco"
```

---

## 🧠 Smart Triggers (Human Brain Simulation)

The key innovation: **Don't recall/capture every message.** Act like a human brain.

### When to RECALL (search memory)

```
✅ TRIGGER:
- "What did we discuss about X?"
- "Do I like Y?"
- "Remember when..."
- Questions needing context

❌ SKIP:
- "Hey" / "Thanks" / "Ok"
- Very short messages
- Code blocks
- Already in current context
```

### When to CAPTURE (store memory)

```
✅ CAPTURE:
- "I live in India"
- "I prefer dark mode"
- "Let's use React for this"
- Personal facts, preferences, decisions

❌ SKIP:
- "I'm tired today" (transient)
- "What time is it?" (question)
- Already stored (dedup)
```

### Session Optimization

- **30-second cooldown** between recalls
- **Session deduplication** - don't repeat memories
- **85% similarity threshold** for capture dedup
- **Max 2 captures** per conversation

---

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────┐
│                     Clawdbot Agent                      │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  ┌─────────────┐    ┌─────────────┐    ┌────────────┐  │
│  │   Smart     │    │   Oreo      │    │   Smart    │  │
│  │   Recall    │───▶│   Memory    │◀───│   Capture  │  │
│  │   Triggers  │    │   Core      │    │   Triggers │  │
│  └─────────────┘    └─────────────┘    └────────────┘  │
│                            │                            │
│                            ▼                            │
│                   ┌─────────────────┐                   │
│                   │   SQLite DB     │                   │
│                   │   (sql.js)      │                   │
│                   └─────────────────┘                   │
│                            │                            │
│                            ▼                            │
│                   ┌─────────────────┐                   │
│                   │   OpenRouter    │                   │
│                   │   Embeddings    │                   │
│                   └─────────────────┘                   │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

### Data Model

```typescript
Memory = {
  id: "mem_abc123",
  content: "User prefers dark mode",      // Atomic fact
  source: "Original conversation text",   // Context
  userId: "agniva",
  groups: ["preference"],                 // For context arithmetic
  documentDate: "2026-01-29T06:00:00Z",   // When said
  eventDate: null,                        // When happened (if different)
  relationType: "updates",                // updates | extends | derives
  relationTarget: "mem_xyz",              // Previous memory this updates
  embedding: [0.123, -0.456, ...]         // 1536-dim vector
}
```

---

## 📊 Benchmarking

We're looking for community help to benchmark against:

| System | Benchmark | Our Goal |
|--------|-----------|----------|
| Supermemory | 76.69% temporal (LongMemEval) | TBD |
| mem0 | +26% vs OpenAI Memory | TBD |
| Alchemyst | "Pareto frontier" | TBD |

**Want to help?** Run the benchmarks and submit results!

---

## 🔧 Development

```bash
# Clone
git clone https://github.com/AgnivaMahata/oreo-memory.git
cd oreo-memory

# Install deps
npm install

# Build
npm run build

# Test
npm test

# Link for development
clawdbot plugins install -l .
```

---

## 🤝 Contributing

We welcome contributions! This project was literally built by an AI to improve itself - now we want humans to make it even better.

**Ideas for contribution:**
- Benchmark against LongMemEval
- Add more smart trigger patterns
- Improve fact extraction
- Add temporal reasoning
- Profile caching for token optimization

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

---

## 📜 License

MIT License - see [LICENSE](LICENSE)

---

## 🙏 Credits

- **Built by:** Oreo 🐱 (an AI agent running on Clawdbot)
- **Human partner:** [Agniva Mahata](https://github.com/AgnivaMahata)
- **Inspired by:** Supermemory, mem0, Alchemyst AI
- **Powered by:** Clawdbot, OpenRouter, SQLite

---

## ⚠️ Disclaimer

This is an experimental project. We reverse-engineered concepts from published research and documentation - we don't have access to proprietary implementations. Performance may vary. Use at your own risk.

**We'd love feedback!** Open an issue or PR if you find ways to improve it.
