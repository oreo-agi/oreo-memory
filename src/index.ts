/**
 * Oreo Memory - Local semantic memory system
 * 
 * A free, local memory system taking the best ideas from:
 * - Supermemory: Atomic memories, dual timestamps, hybrid search
 * - mem0: Multi-level memory, deduplication, simple API
 * - Alchemyst AI: Context arithmetic, hierarchical groups
 */

import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import OpenAI from 'openai';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';

// Types
export interface Memory {
  id: string;
  content: string;
  source?: string;
  userId: string;
  groups: string[];
  documentDate: string;
  eventDate?: string;
  createdAt: string;
  relationType?: 'updates' | 'extends' | 'derives';
  relationTarget?: string;
  supersededBy?: string;
  similarity?: number;
}

export interface SearchOptions {
  userId?: string;
  groups?: string[];
  includeSuperseded?: boolean;
  limit?: number;
  minSimilarity?: number;
}

export interface ExtractedFact {
  content: string;
  groups: string[];
  eventDate?: string;
  importance: 'high' | 'medium' | 'low';
}

// Cosine similarity
function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom ? dot / denom : 0;
}

// Main Memory class
export class OreoMemory {
  private db!: SqlJsDatabase;
  private dbPath: string;
  private openai?: OpenAI;
  private embeddingModel: string;
  private initialized = false;

  constructor(options: {
    dbPath?: string;
    apiKey?: string;
    embeddingModel?: string;
    baseUrl?: string;
  } = {}) {
    this.dbPath = options.dbPath || path.join(__dirname, '..', 'db', 'memories.db');
    // Use OpenRouter model format by default
    this.embeddingModel = options.embeddingModel || 'openai/text-embedding-3-small';
    
    // Initialize OpenAI client (works with OpenRouter too!)
    // Priority: explicit apiKey > OPENROUTER_API_KEY > OPENAI_API_KEY
    const apiKey = options.apiKey || process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY;
    const baseUrl = options.baseUrl || (process.env.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1' : undefined);
    
    if (apiKey) {
      this.openai = new OpenAI({ 
        apiKey,
        baseURL: baseUrl,
        defaultHeaders: baseUrl?.includes('openrouter') ? {
          'HTTP-Referer': 'https://clawd.bot',
          'X-Title': 'Oreo Memory',
        } : undefined,
      });
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    
    const SQL = await initSqlJs();
    
    // Ensure directory exists
    const dbDir = path.dirname(this.dbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    
    // Load existing database or create new one
    if (fs.existsSync(this.dbPath)) {
      const buffer = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(buffer);
    } else {
      this.db = new SQL.Database();
    }
    
    this.initSchema();
    this.initialized = true;
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        source TEXT,
        user_id TEXT NOT NULL,
        groups TEXT,
        document_date TEXT,
        event_date TEXT,
        created_at TEXT NOT NULL,
        relation_type TEXT,
        relation_target TEXT,
        superseded_by TEXT,
        embedding TEXT
      )
    `);
    
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_id ON memories(user_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_created_at ON memories(created_at)');
    this.save();
  }

  private save(): void {
    const data = this.db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(this.dbPath, buffer);
  }

  private generateId(content: string, userId: string): string {
    const hash = crypto
      .createHash('sha256')
      .update(`${content}:${userId}:${Date.now()}`)
      .digest('hex')
      .slice(0, 12);
    return `mem_${hash}`;
  }

  private async getEmbedding(text: string): Promise<number[] | null> {
    if (!this.openai) return null;
    
    try {
      const response = await this.openai.embeddings.create({
        model: this.embeddingModel,
        input: text,
      });
      return response.data[0].embedding;
    } catch (error) {
      console.error('Embedding error:', error);
      return null;
    }
  }

  async add(options: {
    content: string;
    userId: string;
    groups?: string[];
    source?: string;
    documentDate?: string;
    eventDate?: string;
    relationType?: 'updates' | 'extends' | 'derives';
    relationTarget?: string;
  }): Promise<string> {
    await this.init();
    
    const id = this.generateId(options.content, options.userId);
    const groups = options.groups || [];
    const documentDate = options.documentDate || new Date().toISOString();
    const createdAt = new Date().toISOString();
    
    // Get embedding
    const embedding = await this.getEmbedding(options.content);
    
    // If updating, mark old memory as superseded
    if (options.relationType === 'updates' && options.relationTarget) {
      this.db.run(
        'UPDATE memories SET superseded_by = ? WHERE id = ?',
        [id, options.relationTarget]
      );
    }
    
    // Insert
    this.db.run(`
      INSERT INTO memories (
        id, content, source, user_id, groups,
        document_date, event_date, created_at,
        relation_type, relation_target, embedding
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id,
      options.content,
      options.source || null,
      options.userId,
      JSON.stringify(groups),
      documentDate,
      options.eventDate || null,
      createdAt,
      options.relationType || null,
      options.relationTarget || null,
      embedding ? JSON.stringify(embedding) : null
    ]);
    
    this.save();
    return id;
  }

  async search(query: string, options: SearchOptions = {}): Promise<Memory[]> {
    await this.init();
    
    const {
      userId,
      groups,
      includeSuperseded = false,
      limit = 10,
      minSimilarity = 0.5,
    } = options;
    
    // Get query embedding
    const queryEmbedding = await this.getEmbedding(query);
    
    // Build query
    let sql = 'SELECT * FROM memories WHERE 1=1';
    const params: any[] = [];
    
    if (userId) {
      sql += ' AND user_id = ?';
      params.push(userId);
    }
    
    if (!includeSuperseded) {
      sql += ' AND superseded_by IS NULL';
    }
    
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    
    const rows: any[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    
    // Score and filter
    const results: Memory[] = [];
    
    for (const row of rows) {
      const memGroups = JSON.parse(row.groups || '[]');
      
      // Group filtering (intersection)
      if (groups && groups.length > 0) {
        if (!groups.every(g => memGroups.includes(g))) {
          continue;
        }
      }
      
      // Calculate similarity
      let similarity = 0;
      if (queryEmbedding && row.embedding) {
        const memEmbedding = JSON.parse(row.embedding);
        similarity = cosineSimilarity(queryEmbedding, memEmbedding);
        
        if (similarity < minSimilarity) {
          continue;
        }
      } else {
        // Fallback: simple text matching
        similarity = query.toLowerCase().includes(row.content.toLowerCase().slice(0, 20)) ? 0.8 : 0.3;
      }
      
      results.push({
        id: row.id,
        content: row.content,
        source: row.source,
        userId: row.user_id,
        groups: memGroups,
        documentDate: row.document_date,
        eventDate: row.event_date,
        createdAt: row.created_at,
        relationType: row.relation_type,
        relationTarget: row.relation_target,
        supersededBy: row.superseded_by,
        similarity,
      });
    }
    
    // Sort by similarity and limit
    results.sort((a, b) => (b.similarity || 0) - (a.similarity || 0));
    return results.slice(0, limit);
  }

  async profile(userId: string, limit = 20): Promise<{ userId: string; memoryCount: number; memories: Memory[] }> {
    await this.init();
    
    const stmt = this.db.prepare(`
      SELECT * FROM memories
      WHERE user_id = ? AND superseded_by IS NULL
      ORDER BY created_at DESC
      LIMIT ?
    `);
    stmt.bind([userId, limit]);
    
    const rows: any[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    
    const memories = rows.map(row => ({
      id: row.id,
      content: row.content,
      source: row.source,
      userId: row.user_id,
      groups: JSON.parse(row.groups || '[]'),
      documentDate: row.document_date,
      eventDate: row.event_date,
      createdAt: row.created_at,
      relationType: row.relation_type,
      relationTarget: row.relation_target,
      supersededBy: row.superseded_by,
    }));
    
    return {
      userId,
      memoryCount: memories.length,
      memories,
    };
  }

  async forget(memoryId: string): Promise<boolean> {
    await this.init();
    
    const countBefore = this.db.exec('SELECT COUNT(*) FROM memories')[0]?.values[0][0] as number;
    this.db.run('DELETE FROM memories WHERE id = ?', [memoryId]);
    const countAfter = this.db.exec('SELECT COUNT(*) FROM memories')[0]?.values[0][0] as number;
    
    this.save();
    return countBefore > countAfter;
  }

  async count(userId?: string): Promise<number> {
    await this.init();
    
    const sql = userId
      ? `SELECT COUNT(*) as count FROM memories WHERE user_id = '${userId}'`
      : 'SELECT COUNT(*) as count FROM memories';
    
    const result = this.db.exec(sql);
    return (result[0]?.values[0][0] as number) || 0;
  }

  async listGroups(userId?: string): Promise<string[]> {
    await this.init();
    
    const sql = userId
      ? `SELECT DISTINCT groups FROM memories WHERE user_id = '${userId}'`
      : 'SELECT DISTINCT groups FROM memories';
    
    const result = this.db.exec(sql);
    
    const allGroups = new Set<string>();
    for (const row of result[0]?.values || []) {
      if (row[0]) {
        const groups = JSON.parse(row[0] as string);
        groups.forEach((g: string) => allGroups.add(g));
      }
    }
    
    return Array.from(allGroups).sort();
  }

  close(): void {
    if (this.db) {
      this.save();
      this.db.close();
    }
  }
}

// Fact extractor
export class FactExtractor {
  private openai?: OpenAI;
  private model: string;

  constructor(options: {
    apiKey?: string;
    model?: string;
    baseUrl?: string;
  } = {}) {
    // Use OpenRouter model format by default
    this.model = options.model || 'openai/gpt-4o-mini';
    
    // Priority: explicit apiKey > OPENROUTER_API_KEY > OPENAI_API_KEY
    const apiKey = options.apiKey || process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY;
    const baseUrl = options.baseUrl || (process.env.OPENROUTER_API_KEY ? 'https://openrouter.ai/api/v1' : undefined);
    
    if (apiKey) {
      this.openai = new OpenAI({ 
        apiKey,
        baseURL: baseUrl,
        defaultHeaders: baseUrl?.includes('openrouter') ? {
          'HTTP-Referer': 'https://clawd.bot',
          'X-Title': 'Oreo Memory',
        } : undefined,
      });
    }
  }

  async extract(conversation: string, userId: string): Promise<ExtractedFact[]> {
    if (!this.openai) {
      return this.fallbackExtract(conversation);
    }

    const prompt = `Extract atomic facts from this conversation. Output JSON array only.

Rules:
1. Each fact should be self-contained (one piece of information)
2. Resolve pronouns (use actual names/things)
3. Include temporal context when relevant
4. Categorize with groups: personal, work, project, preference, relationship, technical, temporal

Conversation:
${conversation}

Output format:
[{"content": "fact", "groups": ["group1"], "importance": "high|medium|low"}]`;

    try {
      const response = await this.openai.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: 'Extract facts as JSON. Output only valid JSON array.' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.1,
      });

      let content = response.choices[0].message.content?.trim() || '[]';
      
      // Handle markdown code blocks
      if (content.startsWith('```')) {
        content = content.split('```')[1];
        if (content.startsWith('json')) {
          content = content.slice(4);
        }
      }
      
      return JSON.parse(content);
    } catch (error) {
      console.error('Extraction error:', error);
      return this.fallbackExtract(conversation);
    }
  }

  private fallbackExtract(conversation: string): ExtractedFact[] {
    // Simple fallback: split into sentences
    const sentences = conversation.split(/[.!?]+/).filter(s => s.trim().length > 20);
    
    return sentences.slice(0, 5).map(s => ({
      content: s.trim(),
      groups: ['raw'],
      importance: 'medium' as const,
    }));
  }
}

// Helper to extract and store
export async function extractAndStore(
  memory: OreoMemory,
  conversation: string,
  userId: string,
  documentDate?: string
): Promise<string[]> {
  const extractor = new FactExtractor();
  const facts = await extractor.extract(conversation, userId);
  
  const ids: string[] = [];
  for (const fact of facts) {
    const id = await memory.add({
      content: fact.content,
      userId,
      groups: fact.groups,
      source: conversation.slice(0, 500),
      documentDate,
      eventDate: fact.eventDate,
    });
    ids.push(id);
  }
  
  return ids;
}

// Export default
export default OreoMemory;

// CLI test
if (require.main === module) {
  (async () => {
    console.log('🧠 Testing Oreo Memory...\n');
    
    const mem = new OreoMemory();
    await mem.init();
    
    // Check if OpenRouter is configured
    const hasApi = !!process.env.OPENROUTER_API_KEY || !!process.env.OPENAI_API_KEY;
    console.log(`API configured: ${hasApi ? '✅ Yes' : '❌ No (will use fallback matching)'}\n`);
    
    // Test add
    console.log('Adding test memory...');
    const id = await mem.add({
      content: 'Agniva lives in India and works in IST timezone',
      userId: 'agniva',
      groups: ['personal', 'location'],
    });
    console.log(`Added: ${id}`);
    
    // Test count
    const count = await mem.count();
    console.log(`Total memories: ${count}`);
    
    // Test search
    console.log('\n🔍 Searching: "Where does the user live?"');
    const results = await mem.search('Where does the user live?', { 
      userId: 'agniva',
      minSimilarity: 0.3  // Lower threshold for better recall
    });
    
    if (results.length === 0) {
      console.log('  No results found');
    } else {
      for (const r of results) {
        console.log(`  [${(r.similarity || 0).toFixed(3)}] ${r.content}`);
      }
    }
    
    // Test profile
    console.log('\n👤 User profile:');
    const profile = await mem.profile('agniva');
    console.log(`  Memories: ${profile.memoryCount}`);
    for (const m of profile.memories) {
      console.log(`  - ${m.content}`);
    }
    
    // Test groups
    const groups = await mem.listGroups();
    console.log(`\n🏷️  Groups: ${groups.join(', ')}`);
    
    mem.close();
    console.log('\n✅ Done!');
  })();
}
