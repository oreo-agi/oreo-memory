"""
Fact Extractor - Extract atomic facts from conversations.

This module uses an LLM to extract structured facts from raw conversation text.
"""

import json
import os
from typing import List, Dict, Any, Optional
from datetime import datetime

try:
    from openai import OpenAI
    HAS_OPENAI = True
except ImportError:
    HAS_OPENAI = False


EXTRACTION_PROMPT = """You are a fact extractor. Given a conversation snippet, extract atomic facts.

Rules:
1. Each fact should be self-contained and atomic (one piece of information)
2. Resolve pronouns and references (use actual names/things)
3. Include temporal context when relevant
4. Categorize each fact with appropriate groups
5. If a fact updates/contradicts a previous fact, note this

Output JSON array of facts:
[
  {
    "content": "The atomic fact, clearly stated",
    "groups": ["category1", "category2"],
    "event_date": "YYYY-MM-DD or null if not specified",
    "importance": "high|medium|low"
  }
]

Groups to use:
- personal: About the user personally (location, preferences, traits)
- work: Professional/work related
- project: Specific projects or tasks
- preference: Likes, dislikes, preferences
- relationship: About other people in their life
- technical: Technical knowledge or decisions
- temporal: Time-specific information
- meta: About how to interact with them

Only extract facts that seem worth remembering long-term. Skip:
- Greetings, small talk
- Questions without answers
- Temporary/transient information
- Duplicate information already covered

Conversation:
{conversation}

Extract facts (JSON array only, no other text):"""


class FactExtractor:
    """Extract atomic facts from conversation text using LLM."""
    
    def __init__(
        self,
        model: str = "gpt-4o-mini",
        openai_api_key: Optional[str] = None,
        base_url: Optional[str] = None
    ):
        """
        Initialize extractor.
        
        Args:
            model: LLM model to use for extraction
            openai_api_key: API key (or set OPENAI_API_KEY env var)
            base_url: Optional base URL (for OpenRouter, etc.)
        """
        self.model = model
        
        if HAS_OPENAI:
            api_key = openai_api_key or os.environ.get("OPENAI_API_KEY")
            self.client = OpenAI(
                api_key=api_key,
                base_url=base_url
            ) if api_key else None
        else:
            self.client = None
    
    def extract(
        self,
        conversation: str,
        user_id: str,
        document_date: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """
        Extract atomic facts from conversation.
        
        Args:
            conversation: Raw conversation text
            user_id: User ID to associate facts with
            document_date: When the conversation happened
            
        Returns:
            List of extracted facts with metadata
        """
        if not self.client:
            return self._fallback_extract(conversation, user_id, document_date)
        
        document_date = document_date or datetime.utcnow().isoformat()
        
        try:
            response = self.client.chat.completions.create(
                model=self.model,
                messages=[
                    {
                        "role": "system",
                        "content": "You are a precise fact extractor. Output only valid JSON."
                    },
                    {
                        "role": "user", 
                        "content": EXTRACTION_PROMPT.format(conversation=conversation)
                    }
                ],
                temperature=0.1,
                max_tokens=2000
            )
            
            content = response.choices[0].message.content.strip()
            
            # Parse JSON (handle potential markdown code blocks)
            if content.startswith("```"):
                content = content.split("```")[1]
                if content.startswith("json"):
                    content = content[4:]
            
            facts = json.loads(content)
            
            # Add metadata to each fact
            for fact in facts:
                fact["user_id"] = user_id
                fact["document_date"] = document_date
                fact["source"] = conversation[:500]  # Keep first 500 chars as source
            
            return facts
            
        except Exception as e:
            print(f"Extraction error: {e}")
            return self._fallback_extract(conversation, user_id, document_date)
    
    def _fallback_extract(
        self,
        conversation: str,
        user_id: str,
        document_date: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """
        Simple fallback extraction without LLM.
        Just stores the conversation as a single fact.
        """
        document_date = document_date or datetime.utcnow().isoformat()
        
        # Basic heuristic: store non-empty lines as separate facts
        lines = [line.strip() for line in conversation.split('\n') if line.strip()]
        
        facts = []
        for line in lines[:10]:  # Limit to 10 lines
            if len(line) > 20:  # Skip very short lines
                facts.append({
                    "content": line,
                    "groups": ["raw"],
                    "user_id": user_id,
                    "document_date": document_date,
                    "source": conversation[:500],
                    "importance": "medium"
                })
        
        return facts


def extract_and_store(
    conversation: str,
    user_id: str,
    memory,
    document_date: Optional[str] = None,
    model: str = "gpt-4o-mini"
) -> List[str]:
    """
    Convenience function: Extract facts and store them in memory.
    
    Args:
        conversation: Raw conversation text
        user_id: User ID
        memory: Memory instance
        document_date: When conversation happened
        model: LLM model for extraction
        
    Returns:
        List of created memory IDs
    """
    extractor = FactExtractor(model=model)
    facts = extractor.extract(conversation, user_id, document_date)
    
    memory_ids = []
    for fact in facts:
        mem_id = memory.add(
            content=fact["content"],
            user_id=fact["user_id"],
            groups=fact.get("groups", []),
            source=fact.get("source"),
            document_date=fact.get("document_date"),
            event_date=fact.get("event_date")
        )
        memory_ids.append(mem_id)
    
    return memory_ids


# CLI for testing
if __name__ == "__main__":
    import sys
    
    if len(sys.argv) < 2:
        print("Usage: python extractor.py <conversation_text>")
        sys.exit(1)
    
    conversation = sys.argv[1]
    extractor = FactExtractor()
    facts = extractor.extract(conversation, user_id="test")
    
    print(f"Extracted {len(facts)} facts:")
    for fact in facts:
        print(f"  [{fact.get('importance', '?')}] {fact['content']}")
        print(f"       Groups: {fact.get('groups', [])}")
