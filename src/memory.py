"""
Oreo Memory - A local semantic memory system.

Usage:
    from oreo_memory import Memory
    
    mem = Memory()
    mem.add("Agniva lives in India", user_id="agniva", groups=["personal"])
    results = mem.search("Where does the user live?", user_id="agniva")
"""

import sqlite3
import json
import hashlib
import os
from datetime import datetime
from typing import Optional, List, Dict, Any
from pathlib import Path

try:
    from openai import OpenAI
    HAS_OPENAI = True
except ImportError:
    HAS_OPENAI = False

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    HAS_NUMPY = False


def cosine_similarity(a: List[float], b: List[float]) -> float:
    """Compute cosine similarity between two vectors."""
    if HAS_NUMPY:
        a, b = np.array(a), np.array(b)
        return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b)))
    else:
        # Pure Python fallback
        dot = sum(x * y for x, y in zip(a, b))
        norm_a = sum(x * x for x in a) ** 0.5
        norm_b = sum(x * x for x in b) ** 0.5
        return dot / (norm_a * norm_b) if norm_a and norm_b else 0.0


class Memory:
    """
    Local semantic memory with context arithmetic.
    
    Features:
    - Atomic fact storage with embeddings
    - Semantic search with cosine similarity
    - Group-based filtering (context arithmetic)
    - Temporal metadata
    - Relationship tracking (updates/extends/derives)
    """
    
    SCHEMA = """
    CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        source TEXT,
        user_id TEXT NOT NULL,
        groups TEXT,  -- JSON array
        
        -- Temporal
        document_date TEXT,
        event_date TEXT,
        created_at TEXT NOT NULL,
        
        -- Relationships
        relation_type TEXT,  -- updates | extends | derives
        relation_target TEXT,
        superseded_by TEXT,  -- If this memory was updated
        
        -- Embedding
        embedding TEXT  -- JSON array of floats
    );
    
    CREATE INDEX IF NOT EXISTS idx_user_id ON memories(user_id);
    CREATE INDEX IF NOT EXISTS idx_groups ON memories(groups);
    CREATE INDEX IF NOT EXISTS idx_created_at ON memories(created_at);
    """
    
    def __init__(
        self,
        db_path: Optional[str] = None,
        embedding_model: str = "text-embedding-3-small",
        openai_api_key: Optional[str] = None
    ):
        """
        Initialize memory system.
        
        Args:
            db_path: Path to SQLite database. Defaults to ./db/memories.db
            embedding_model: OpenAI embedding model to use
            openai_api_key: API key (or set OPENAI_API_KEY env var)
        """
        if db_path is None:
            db_path = Path(__file__).parent.parent / "db" / "memories.db"
        
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        
        self.embedding_model = embedding_model
        
        # Initialize OpenAI client
        if HAS_OPENAI:
            api_key = openai_api_key or os.environ.get("OPENAI_API_KEY")
            if api_key:
                self.openai = OpenAI(api_key=api_key)
            else:
                self.openai = None
        else:
            self.openai = None
        
        # Initialize database
        self._init_db()
    
    def _init_db(self):
        """Create database tables if they don't exist."""
        with sqlite3.connect(self.db_path) as conn:
            conn.executescript(self.SCHEMA)
    
    def _get_embedding(self, text: str) -> Optional[List[float]]:
        """Get embedding for text using OpenAI."""
        if not self.openai:
            return None
        
        try:
            response = self.openai.embeddings.create(
                model=self.embedding_model,
                input=text
            )
            return response.data[0].embedding
        except Exception as e:
            print(f"Embedding error: {e}")
            return None
    
    def _generate_id(self, content: str, user_id: str) -> str:
        """Generate a unique memory ID."""
        hash_input = f"{content}:{user_id}:{datetime.utcnow().isoformat()}"
        return "mem_" + hashlib.sha256(hash_input.encode()).hexdigest()[:12]
    
    def add(
        self,
        content: str,
        user_id: str,
        groups: Optional[List[str]] = None,
        source: Optional[str] = None,
        document_date: Optional[str] = None,
        event_date: Optional[str] = None,
        relation_type: Optional[str] = None,
        relation_target: Optional[str] = None
    ) -> str:
        """
        Add a memory.
        
        Args:
            content: The atomic fact/memory content
            user_id: User this memory belongs to
            groups: List of groups for filtering (e.g., ["personal", "work"])
            source: Original text chunk this was extracted from
            document_date: When the content was said/written
            event_date: When the event actually happened (if different)
            relation_type: How this relates to another memory (updates|extends|derives)
            relation_target: ID of the related memory
            
        Returns:
            Memory ID
        """
        memory_id = self._generate_id(content, user_id)
        groups = groups or []
        document_date = document_date or datetime.utcnow().isoformat()
        
        # Get embedding
        embedding = self._get_embedding(content)
        
        # If this updates another memory, mark the old one as superseded
        if relation_type == "updates" and relation_target:
            with sqlite3.connect(self.db_path) as conn:
                conn.execute(
                    "UPDATE memories SET superseded_by = ? WHERE id = ?",
                    (memory_id, relation_target)
                )
        
        # Insert new memory
        with sqlite3.connect(self.db_path) as conn:
            conn.execute(
                """
                INSERT INTO memories (
                    id, content, source, user_id, groups,
                    document_date, event_date, created_at,
                    relation_type, relation_target, embedding
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    memory_id,
                    content,
                    source,
                    user_id,
                    json.dumps(groups),
                    document_date,
                    event_date,
                    datetime.utcnow().isoformat(),
                    relation_type,
                    relation_target,
                    json.dumps(embedding) if embedding else None
                )
            )
        
        return memory_id
    
    def search(
        self,
        query: str,
        user_id: Optional[str] = None,
        groups: Optional[List[str]] = None,
        include_superseded: bool = False,
        limit: int = 10,
        min_similarity: float = 0.5
    ) -> List[Dict[str, Any]]:
        """
        Semantic search with context arithmetic.
        
        The search applies:
        1. Semantic similarity (embedding cosine similarity)
        2. ∩ User filter (if specified)
        3. ∩ Group filter (if specified)  
        4. − Superseded memories (unless include_superseded=True)
        5. → Rank by similarity
        6. → Top K
        
        Args:
            query: Search query
            user_id: Filter to specific user
            groups: Filter to memories in ALL specified groups (intersection)
            include_superseded: Whether to include superseded memories
            limit: Maximum results to return
            min_similarity: Minimum cosine similarity threshold
            
        Returns:
            List of matching memories with similarity scores
        """
        # Get query embedding
        query_embedding = self._get_embedding(query)
        
        # Build SQL query
        sql = "SELECT * FROM memories WHERE 1=1"
        params = []
        
        if user_id:
            sql += " AND user_id = ?"
            params.append(user_id)
        
        if not include_superseded:
            sql += " AND superseded_by IS NULL"
        
        with sqlite3.connect(self.db_path) as conn:
            conn.row_factory = sqlite3.Row
            cursor = conn.execute(sql, params)
            rows = cursor.fetchall()
        
        # Score and filter results
        results = []
        for row in rows:
            memory = dict(row)
            
            # Parse JSON fields
            memory["groups"] = json.loads(memory["groups"]) if memory["groups"] else []
            
            # Group filtering (intersection - must match ALL groups)
            if groups:
                if not all(g in memory["groups"] for g in groups):
                    continue
            
            # Compute similarity
            if query_embedding and memory["embedding"]:
                mem_embedding = json.loads(memory["embedding"])
                similarity = cosine_similarity(query_embedding, mem_embedding)
                
                if similarity < min_similarity:
                    continue
                    
                memory["similarity"] = similarity
            else:
                # No embeddings - use basic text matching
                memory["similarity"] = 1.0 if query.lower() in memory["content"].lower() else 0.0
                if memory["similarity"] < min_similarity:
                    continue
            
            # Remove embedding from results (too large)
            del memory["embedding"]
            results.append(memory)
        
        # Sort by similarity and limit
        results.sort(key=lambda x: x["similarity"], reverse=True)
        return results[:limit]
    
    def profile(self, user_id: str, limit: int = 20) -> Dict[str, Any]:
        """
        Get a user's profile - their most important/recent memories.
        
        Returns:
            Dict with user_id and list of key memories
        """
        # Get recent non-superseded memories
        with sqlite3.connect(self.db_path) as conn:
            conn.row_factory = sqlite3.Row
            cursor = conn.execute(
                """
                SELECT id, content, groups, document_date, created_at
                FROM memories
                WHERE user_id = ? AND superseded_by IS NULL
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (user_id, limit)
            )
            rows = cursor.fetchall()
        
        memories = []
        for row in rows:
            mem = dict(row)
            mem["groups"] = json.loads(mem["groups"]) if mem["groups"] else []
            memories.append(mem)
        
        return {
            "user_id": user_id,
            "memory_count": len(memories),
            "memories": memories
        }
    
    def forget(self, memory_id: str) -> bool:
        """
        Delete a memory.
        
        Args:
            memory_id: ID of memory to delete
            
        Returns:
            True if deleted, False if not found
        """
        with sqlite3.connect(self.db_path) as conn:
            cursor = conn.execute(
                "DELETE FROM memories WHERE id = ?",
                (memory_id,)
            )
            return cursor.rowcount > 0
    
    def count(self, user_id: Optional[str] = None) -> int:
        """Get total memory count."""
        with sqlite3.connect(self.db_path) as conn:
            if user_id:
                cursor = conn.execute(
                    "SELECT COUNT(*) FROM memories WHERE user_id = ?",
                    (user_id,)
                )
            else:
                cursor = conn.execute("SELECT COUNT(*) FROM memories")
            return cursor.fetchone()[0]
    
    def list_groups(self, user_id: Optional[str] = None) -> List[str]:
        """Get all unique groups."""
        with sqlite3.connect(self.db_path) as conn:
            if user_id:
                cursor = conn.execute(
                    "SELECT DISTINCT groups FROM memories WHERE user_id = ?",
                    (user_id,)
                )
            else:
                cursor = conn.execute("SELECT DISTINCT groups FROM memories")
            
            all_groups = set()
            for row in cursor.fetchall():
                if row[0]:
                    all_groups.update(json.loads(row[0]))
            return sorted(all_groups)


# CLI for testing
if __name__ == "__main__":
    import sys
    
    mem = Memory()
    
    if len(sys.argv) < 2:
        print("Usage: python memory.py <command> [args]")
        print("Commands: add, search, profile, count, groups")
        sys.exit(1)
    
    cmd = sys.argv[1]
    
    if cmd == "add":
        content = sys.argv[2] if len(sys.argv) > 2 else "Test memory"
        user_id = sys.argv[3] if len(sys.argv) > 3 else "default"
        mem_id = mem.add(content, user_id)
        print(f"Added: {mem_id}")
    
    elif cmd == "search":
        query = sys.argv[2] if len(sys.argv) > 2 else "test"
        user_id = sys.argv[3] if len(sys.argv) > 3 else None
        results = mem.search(query, user_id)
        for r in results:
            print(f"[{r['similarity']:.2f}] {r['content']}")
    
    elif cmd == "profile":
        user_id = sys.argv[2] if len(sys.argv) > 2 else "default"
        profile = mem.profile(user_id)
        print(f"User: {profile['user_id']}")
        print(f"Memories: {profile['memory_count']}")
        for m in profile["memories"]:
            print(f"  - {m['content']}")
    
    elif cmd == "count":
        print(f"Total memories: {mem.count()}")
    
    elif cmd == "groups":
        print(f"Groups: {mem.list_groups()}")
