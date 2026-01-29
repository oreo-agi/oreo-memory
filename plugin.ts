/**
 * Oreo Memory - Clawdbot Plugin v0.2.0
 * 
 * Semantic long-term memory with context arithmetic.
 * Built by Oreo, for Oreo. 🧠
 * 
 * Features:
 * - Smart Auto-recall: Only when context is needed (human-brain simulation)
 * - Smart Auto-capture: Only facts worth remembering
 * - Session deduplication: Don't repeat memories
 * - Profile caching: Reduce token costs
 * - Tools: oreo_memory_recall, oreo_memory_store, oreo_memory_forget, oreo_memory_profile
 */

import { Type } from "@sinclair/typebox";
import type { ClawdbotPluginApi } from "clawdbot/plugin-sdk";
import { OreoMemory, FactExtractor } from "./dist/index.js";

// ============================================================================
// Config Schema
// ============================================================================

interface PluginConfig {
  dbPath?: string;
  embedding?: {
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  };
  autoRecall?: boolean;
  autoCapture?: boolean;
  maxRecallResults?: number;
  minSimilarity?: number;
  smartTriggers?: boolean; // Enable human-brain simulation
}

// ============================================================================
// SMART TRIGGERS - Human Brain Simulation
// ============================================================================

// When to RECALL memories (search)
const RECALL_TRIGGERS = [
  // Questions about the past
  /what did (we|i|you) (discuss|talk|say|decide|agree)/i,
  /remember when/i,
  /last time/i,
  /previously/i,
  /before/i,
  /history/i,
  
  // Preference/personal queries
  /what (do i|is my|are my)/i,
  /my (favorite|preferred|usual)/i,
  /do i (like|prefer|want|need|have)/i,
  /where (do i|am i)/i,
  /who (is|am i|do i)/i,
  
  // Context requests
  /remind me/i,
  /what do you know about/i,
  /tell me about (me|my|myself)/i,
  /context/i,
  
  // Continuations that need history
  /as (we|i) (said|mentioned|discussed)/i,
  /like (i|we) said/i,
];

// When NOT to recall (skip memory search)
const RECALL_SKIP = [
  // Simple greetings
  /^(hi|hey|hello|yo|sup|what'?s up|good morning|good evening|gm|gn)[\s!?.]*$/i,
  
  // Simple acknowledgments
  /^(ok|okay|sure|yes|no|yeah|yep|nope|thanks|thank you|thx|cool|nice|great|awesome|perfect|got it)[\s!?.]*$/i,
  
  // Very short messages (likely not needing context)
  /^.{0,15}$/,
  
  // Commands
  /^\//,
  
  // Code blocks (technical, not personal)
  /```[\s\S]*```/,
];

function shouldRecall(text: string): { should: boolean; reason: string } {
  // Skip patterns take priority
  for (const pattern of RECALL_SKIP) {
    if (pattern.test(text)) {
      return { should: false, reason: "skip_pattern" };
    }
  }
  
  // Check for explicit recall triggers
  for (const pattern of RECALL_TRIGGERS) {
    if (pattern.test(text)) {
      return { should: true, reason: "explicit_trigger" };
    }
  }
  
  // For medium-length messages, use probabilistic recall
  // (longer messages more likely to need context)
  if (text.length > 50 && text.length < 500) {
    // Questions are more likely to need context
    if (text.includes("?")) {
      return { should: true, reason: "question" };
    }
    // First message in a while might need context
    return { should: true, reason: "medium_message" };
  }
  
  // Long technical messages - skip
  if (text.length >= 500) {
    return { should: false, reason: "long_message" };
  }
  
  // Default: don't recall for short casual messages
  return { should: false, reason: "default_skip" };
}

// When to CAPTURE (store memories)
const CAPTURE_TRIGGERS = [
  // Explicit memory requests
  /remember (that|this)?:?\s/i,
  /don'?t forget/i,
  /keep in mind/i,
  /note (that|this)/i,
  
  // Personal facts
  /\bi (am|'m) (a |from |in |at )/i,
  /\bi (live|work|study) (in|at|from)/i,
  /my (name|age|job|role|company|location|country|city|timezone) is/i,
  /i'?m? (based|located) in/i,
  
  // Preferences
  /i (like|love|prefer|hate|dislike|want|need|enjoy)/i,
  /my (favorite|preferred|usual)/i,
  /i (always|never|usually|typically)/i,
  
  // Decisions
  /let'?s (use|go with|stick with|do)/i,
  /we (decided|agreed|chose|picked)/i,
  /going (to|with) use/i,
  /the plan is/i,
  
  // Contact info
  /my (email|phone|number|address) is/i,
  /[\w.-]+@[\w.-]+\.\w{2,}/,  // Email pattern
  /\+\d{10,}/,  // Phone pattern
  
  // Important relationships
  /my (friend|colleague|boss|partner|wife|husband|brother|sister)/i,
  /(works with|reports to|manages)/i,
];

// When NOT to capture
const CAPTURE_SKIP = [
  // Transient states
  /i'?m? (tired|busy|hungry|bored|happy|sad|excited) (today|right now|atm|rn)/i,
  
  // Questions (we capture answers, not questions)
  /\?$/,
  
  // Acknowledgments
  /^(ok|okay|sure|yes|no|yeah|thanks|cool|nice|great|got it)[\s!?.]*$/i,
  
  // Commands
  /^\//,
  
  // Very short
  /^.{0,20}$/,
  
  // Injected context (don't re-capture)
  /<oreo-memory>/,
  /<relevant-memories>/,
  
  // Code blocks
  /```[\s\S]{100,}```/,
  
  // URLs/links (usually not personal)
  /https?:\/\/\S+/,
];

function shouldCapture(text: string): { should: boolean; reason: string; groups: string[] } {
  // Skip patterns first
  for (const pattern of CAPTURE_SKIP) {
    if (pattern.test(text)) {
      return { should: false, reason: "skip_pattern", groups: [] };
    }
  }
  
  // Check capture triggers and detect groups
  const groups: string[] = [];
  let triggered = false;
  
  for (const pattern of CAPTURE_TRIGGERS) {
    if (pattern.test(text)) {
      triggered = true;
      break;
    }
  }
  
  if (!triggered) {
    return { should: false, reason: "no_trigger", groups: [] };
  }
  
  // Detect groups based on content
  const lower = text.toLowerCase();
  
  if (/prefer|like|love|hate|favorite|usual/i.test(lower)) groups.push("preference");
  if (/decided|agreed|let'?s|going to|plan is/i.test(lower)) groups.push("decision");
  if (/live|location|country|city|timezone|based|from/i.test(lower)) groups.push("location");
  if (/work|job|role|company|study|school/i.test(lower)) groups.push("work");
  if (/email|phone|@|contact/i.test(lower)) groups.push("contact");
  if (/\bi (am|'m)|my (name|age)/i.test(lower)) groups.push("personal");
  if (/friend|colleague|boss|partner|family/i.test(lower)) groups.push("relationship");
  
  if (groups.length === 0) groups.push("general");
  
  return { should: true, reason: "trigger_match", groups };
}

// ============================================================================
// Session Memory (avoid repeating same memories)
// ============================================================================

class SessionCache {
  private recalledIds: Set<string> = new Set();
  private capturedHashes: Set<string> = new Set();
  private lastRecallTime: number = 0;
  private recallCooldownMs: number = 30000; // 30 seconds between recalls
  
  hasRecalled(memoryId: string): boolean {
    return this.recalledIds.has(memoryId);
  }
  
  markRecalled(memoryId: string): void {
    this.recalledIds.add(memoryId);
  }
  
  hasCaptured(text: string): boolean {
    const hash = this.simpleHash(text);
    return this.capturedHashes.has(hash);
  }
  
  markCaptured(text: string): void {
    const hash = this.simpleHash(text);
    this.capturedHashes.add(hash);
  }
  
  canRecall(): boolean {
    const now = Date.now();
    if (now - this.lastRecallTime < this.recallCooldownMs) {
      return false;
    }
    this.lastRecallTime = now;
    return true;
  }
  
  private simpleHash(text: string): string {
    // Simple hash for deduplication
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return hash.toString(16);
  }
  
  clear(): void {
    this.recalledIds.clear();
    this.capturedHashes.clear();
  }
}

// ============================================================================
// Plugin Definition
// ============================================================================

const oreoMemoryPlugin = {
  id: "oreo-memory",
  name: "Oreo Memory",
  description: "Semantic long-term memory with smart triggers",
  kind: "memory" as const,

  register(api: ClawdbotPluginApi) {
    const cfg = (api.pluginConfig || {}) as PluginConfig;
    const smartTriggers = cfg.smartTriggers !== false; // Default: enabled
    
    // Initialize memory system
    const dbPath = cfg.dbPath 
      ? api.resolvePath(cfg.dbPath) 
      : api.resolvePath("./oreo-memory/db/memories.db");
    
    const memory = new OreoMemory({
      dbPath,
      apiKey: cfg.embedding?.apiKey || process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY,
      embeddingModel: cfg.embedding?.model || "openai/text-embedding-3-small",
      baseUrl: cfg.embedding?.baseUrl || "https://openrouter.ai/api/v1",
    });

    // Session cache for deduplication
    const sessionCache = new SessionCache();

    api.logger.info(`oreo-memory: plugin registered (db: ${dbPath}, smartTriggers: ${smartTriggers})`);

    // ========================================================================
    // Tools (same as before)
    // ========================================================================

    api.registerTool(
      {
        name: "oreo_memory_recall",
        label: "Memory Recall",
        description: "Search through Oreo's long-term memories. Use when you need context about user preferences, past decisions, or previously discussed topics.",
        parameters: Type.Object({
          query: Type.String({ description: "Search query" }),
          userId: Type.Optional(Type.String({ description: "Filter by user (default: current)" })),
          groups: Type.Optional(Type.Array(Type.String(), { description: "Filter by groups" })),
          limit: Type.Optional(Type.Number({ description: "Max results (default: 5)" })),
        }),
        async execute(_toolCallId, params) {
          const { query, userId, groups, limit = 5 } = params as {
            query: string;
            userId?: string;
            groups?: string[];
            limit?: number;
          };

          await memory.init();
          const results = await memory.search(query, {
            userId: userId || "default",
            groups,
            limit,
            minSimilarity: cfg.minSimilarity || 0.3,
          });

          if (results.length === 0) {
            return {
              content: [{ type: "text", text: "No relevant memories found." }],
              details: { count: 0 },
            };
          }

          const text = results
            .map((r, i) => 
              `${i + 1}. [${r.groups.join(",")}] ${r.content} (${((r.similarity || 0) * 100).toFixed(0)}%)`
            )
            .join("\n");

          return {
            content: [{ type: "text", text: `Found ${results.length} memories:\n\n${text}` }],
            details: { count: results.length, memories: results.map(r => ({ id: r.id, content: r.content, groups: r.groups, similarity: r.similarity })) },
          };
        },
      },
      { name: "oreo_memory_recall" },
    );

    api.registerTool(
      {
        name: "oreo_memory_store",
        label: "Memory Store",
        description: "Save important information in Oreo's long-term memory. Use for preferences, facts, decisions.",
        parameters: Type.Object({
          content: Type.String({ description: "Information to remember" }),
          userId: Type.Optional(Type.String({ description: "User this memory belongs to" })),
          groups: Type.Optional(Type.Array(Type.String(), { description: "Categories: personal, work, preference, decision, location, contact" })),
        }),
        async execute(_toolCallId, params) {
          const { content, userId, groups } = params as {
            content: string;
            userId?: string;
            groups?: string[];
          };

          await memory.init();
          
          // Check for duplicates
          const existing = await memory.search(content, {
            userId: userId || "default",
            minSimilarity: 0.9,
            limit: 1,
          });

          if (existing.length > 0) {
            return {
              content: [{ type: "text", text: `Similar memory already exists: "${existing[0].content}"` }],
              details: { action: "duplicate", existingId: existing[0].id },
            };
          }

          const captureResult = shouldCapture(content);
          const id = await memory.add({
            content,
            userId: userId || "default",
            groups: groups || captureResult.groups,
          });

          return {
            content: [{ type: "text", text: `Stored: "${content.slice(0, 100)}${content.length > 100 ? '...' : ''}"` }],
            details: { action: "created", id },
          };
        },
      },
      { name: "oreo_memory_store" },
    );

    api.registerTool(
      {
        name: "oreo_memory_forget",
        label: "Memory Forget",
        description: "Delete specific memories.",
        parameters: Type.Object({
          query: Type.Optional(Type.String({ description: "Search to find memory" })),
          memoryId: Type.Optional(Type.String({ description: "Specific memory ID" })),
        }),
        async execute(_toolCallId, params) {
          const { query, memoryId } = params as { query?: string; memoryId?: string };

          await memory.init();

          if (memoryId) {
            const deleted = await memory.forget(memoryId);
            return {
              content: [{ type: "text", text: deleted ? `Memory ${memoryId} forgotten.` : `Memory ${memoryId} not found.` }],
              details: { action: deleted ? "deleted" : "not_found", id: memoryId },
            };
          }

          if (query) {
            const results = await memory.search(query, { minSimilarity: 0.5, limit: 5 });

            if (results.length === 0) {
              return {
                content: [{ type: "text", text: "No matching memories found." }],
                details: { found: 0 },
              };
            }

            if (results.length === 1 && (results[0].similarity || 0) > 0.8) {
              await memory.forget(results[0].id);
              return {
                content: [{ type: "text", text: `Forgotten: "${results[0].content}"` }],
                details: { action: "deleted", id: results[0].id },
              };
            }

            const list = results
              .map(r => `- [${r.id.slice(0, 12)}] ${r.content.slice(0, 60)}...`)
              .join("\n");

            return {
              content: [{ type: "text", text: `Found ${results.length} candidates. Specify memoryId:\n${list}` }],
              details: { action: "candidates", candidates: results.map(r => ({ id: r.id, content: r.content })) },
            };
          }

          return {
            content: [{ type: "text", text: "Provide query or memoryId." }],
            details: { error: "missing_param" },
          };
        },
      },
      { name: "oreo_memory_forget" },
    );

    api.registerTool(
      {
        name: "oreo_memory_profile",
        label: "Memory Profile",
        description: "Get a user's memory profile - their key facts and preferences.",
        parameters: Type.Object({
          userId: Type.Optional(Type.String({ description: "User ID (default: current)" })),
          limit: Type.Optional(Type.Number({ description: "Max memories (default: 20)" })),
        }),
        async execute(_toolCallId, params) {
          const { userId, limit = 20 } = params as { userId?: string; limit?: number };

          await memory.init();
          const profile = await memory.profile(userId || "default", limit);

          if (profile.memoryCount === 0) {
            return {
              content: [{ type: "text", text: `No memories found for user ${profile.userId}.` }],
              details: profile,
            };
          }

          const text = profile.memories
            .map(m => `- [${m.groups.join(",")}] ${m.content}`)
            .join("\n");

          return {
            content: [{ type: "text", text: `Profile for ${profile.userId} (${profile.memoryCount} memories):\n\n${text}` }],
            details: profile,
          };
        },
      },
      { name: "oreo_memory_profile" },
    );

    // ========================================================================
    // Slash Commands
    // ========================================================================

    api.registerCommand({
      name: "remember",
      description: "Save something to Oreo's long-term memory",
      acceptsArgs: true,
      handler: async (ctx) => {
        if (!ctx.args?.trim()) {
          return { text: "Usage: /remember <what to remember>" };
        }

        await memory.init();
        const captureResult = shouldCapture(ctx.args);
        const id = await memory.add({
          content: ctx.args.trim(),
          userId: ctx.senderId || "default",
          groups: captureResult.groups,
        });

        return { text: `🧠 Remembered: "${ctx.args.trim().slice(0, 50)}${ctx.args.length > 50 ? '...' : ''}"` };
      },
    });

    api.registerCommand({
      name: "recall",
      description: "Search Oreo's memories",
      acceptsArgs: true,
      handler: async (ctx) => {
        if (!ctx.args?.trim()) {
          return { text: "Usage: /recall <search query>" };
        }

        await memory.init();
        const results = await memory.search(ctx.args.trim(), {
          userId: ctx.senderId || "default",
          minSimilarity: 0.2,
          limit: 5,
        });

        if (results.length === 0) {
          return { text: "🧠 No memories found." };
        }

        const text = results
          .map((r, i) => `${i + 1}. ${r.content} (${((r.similarity || 0) * 100).toFixed(0)}%)`)
          .join("\n");

        return { text: `🧠 Found ${results.length} memories:\n${text}` };
      },
    });

    // ========================================================================
    // SMART Auto-Recall (Human Brain Simulation)
    // ========================================================================

    if (cfg.autoRecall !== false) {
      api.on("before_agent_start", async (event) => {
        if (!event.prompt || event.prompt.length < 5) return;

        // Smart trigger check
        if (smartTriggers) {
          const recallDecision = shouldRecall(event.prompt);
          
          if (!recallDecision.should) {
            api.logger.debug?.(`oreo-memory: skip recall (${recallDecision.reason})`);
            return;
          }
          
          // Session cooldown
          if (!sessionCache.canRecall()) {
            api.logger.debug?.("oreo-memory: skip recall (cooldown)");
            return;
          }
          
          api.logger.debug?.(`oreo-memory: recall triggered (${recallDecision.reason})`);
        }

        try {
          await memory.init();
          const results = await memory.search(event.prompt, {
            limit: cfg.maxRecallResults || 5,
            minSimilarity: cfg.minSimilarity || 0.3,
          });

          if (results.length === 0) return;

          // Filter out already-recalled memories this session
          const newResults = results.filter(r => !sessionCache.hasRecalled(r.id));
          
          if (newResults.length === 0) {
            api.logger.debug?.("oreo-memory: all memories already recalled this session");
            return;
          }

          // Mark as recalled
          newResults.forEach(r => sessionCache.markRecalled(r.id));

          const memoryContext = newResults
            .map(r => `- [${r.groups.join(",")}] ${r.content}`)
            .join("\n");

          api.logger.info?.(`oreo-memory: injecting ${newResults.length} memories`);

          return {
            prependContext: `<oreo-memory>\nRelevant memories that may help with this conversation:\n${memoryContext}\n</oreo-memory>`,
          };
        } catch (err) {
          api.logger.warn?.(`oreo-memory: recall failed: ${String(err)}`);
        }
      });
    }

    // ========================================================================
    // SMART Auto-Capture (Human Brain Simulation)
    // ========================================================================

    if (cfg.autoCapture !== false) {
      api.on("agent_end", async (event) => {
        if (!event.success || !event.messages || event.messages.length === 0) return;

        try {
          await memory.init();

          // Extract text from user messages only
          const userTexts: string[] = [];
          for (const msg of event.messages) {
            if (!msg || typeof msg !== "object") continue;
            const msgObj = msg as Record<string, unknown>;
            
            if (msgObj.role !== "user") continue;

            const content = msgObj.content;
            if (typeof content === "string") {
              userTexts.push(content);
            } else if (Array.isArray(content)) {
              for (const block of content) {
                if (block && typeof block === "object" && "type" in block && 
                    (block as any).type === "text" && "text" in block) {
                  userTexts.push((block as any).text);
                }
              }
            }
          }

          // Smart capture: filter for worthy content
          let stored = 0;
          for (const text of userTexts) {
            if (!text) continue;
            
            // Smart trigger check
            const captureDecision = shouldCapture(text);
            
            if (!captureDecision.should) {
              api.logger.debug?.(`oreo-memory: skip capture (${captureDecision.reason})`);
              continue;
            }
            
            // Session dedup
            if (sessionCache.hasCaptured(text)) {
              api.logger.debug?.("oreo-memory: skip capture (session dedup)");
              continue;
            }
            
            // Similarity dedup
            const existing = await memory.search(text, { minSimilarity: 0.85, limit: 1 });
            if (existing.length > 0) {
              api.logger.debug?.("oreo-memory: skip capture (similar exists)");
              continue;
            }

            // Store it!
            await memory.add({
              content: text,
              userId: "default",
              groups: captureDecision.groups,
            });
            
            sessionCache.markCaptured(text);
            stored++;
            
            api.logger.info?.(`oreo-memory: captured [${captureDecision.groups.join(",")}] "${text.slice(0, 50)}..."`);
            
            // Limit captures per conversation
            if (stored >= 2) break;
          }

          if (stored > 0) {
            api.logger.info?.(`oreo-memory: auto-captured ${stored} memories`);
          }
        } catch (err) {
          api.logger.warn?.(`oreo-memory: capture failed: ${String(err)}`);
        }
      });
    }

    // ========================================================================
    // CLI Commands
    // ========================================================================

    api.registerCli(
      ({ program }) => {
        const cmd = program
          .command("oreo-memory")
          .description("Oreo Memory plugin commands");

        cmd
          .command("stats")
          .description("Show memory statistics")
          .action(async () => {
            await memory.init();
            const count = await memory.count();
            const groups = await memory.listGroups();
            console.log(`Total memories: ${count}`);
            console.log(`Groups: ${groups.join(", ") || "(none)"}`);
            console.log(`Smart triggers: ${smartTriggers ? "enabled" : "disabled"}`);
          });

        cmd
          .command("search <query>")
          .description("Search memories")
          .option("-l, --limit <n>", "Max results", "5")
          .action(async (query, opts) => {
            await memory.init();
            const results = await memory.search(query, {
              limit: parseInt(opts.limit),
              minSimilarity: 0.1,
            });
            console.log(JSON.stringify(results.map(r => ({
              id: r.id,
              content: r.content,
              groups: r.groups,
              similarity: r.similarity,
            })), null, 2));
          });

        cmd
          .command("add <content>")
          .description("Add a memory")
          .option("-u, --user <id>", "User ID", "default")
          .option("-g, --groups <groups>", "Comma-separated groups")
          .action(async (content, opts) => {
            await memory.init();
            const captureResult = shouldCapture(content);
            const id = await memory.add({
              content,
              userId: opts.user,
              groups: opts.groups ? opts.groups.split(",") : captureResult.groups,
            });
            console.log(`Added: ${id}`);
            console.log(`Groups: ${opts.groups || captureResult.groups.join(",")}`);
          });
          
        cmd
          .command("test-triggers <text>")
          .description("Test if text triggers recall/capture")
          .action(async (text) => {
            const recallResult = shouldRecall(text);
            const captureResult = shouldCapture(text);
            console.log("Recall:", recallResult);
            console.log("Capture:", captureResult);
          });
      },
      { commands: ["oreo-memory"] },
    );

    // ========================================================================
    // Service
    // ========================================================================

    api.registerService({
      id: "oreo-memory",
      start: () => {
        api.logger.info(`oreo-memory: service started (smartTriggers: ${smartTriggers})`);
      },
      stop: () => {
        memory.close();
        sessionCache.clear();
        api.logger.info("oreo-memory: service stopped");
      },
    });
  },
};

export default oreoMemoryPlugin;
