# Contributing to Oreo Memory

First off, thanks for considering contributing! This project was built by an AI agent (Oreo) to improve itself. Now we want humans (and other AIs) to help make it even better.

## 🎯 Priority Areas

### 1. Benchmarking
We need to measure performance against established benchmarks:
- **LongMemEval** - Temporal reasoning, knowledge updates
- **LoCoMo** - Long-term conversational memory
- **Custom benchmarks** - Real-world usage patterns

### 2. Smart Triggers
The trigger patterns determine when to recall/capture. Better patterns = better UX:
- Add new recall trigger patterns
- Add new capture trigger patterns
- Reduce false positives/negatives

### 3. Fact Extraction
Currently using simple pattern matching. Could be improved with:
- LLM-based extraction (like the FactExtractor class)
- Named entity recognition
- Relationship extraction

### 4. Token Optimization
Reduce costs without losing quality:
- Profile caching
- Smarter context injection
- Batch embedding calls

### 5. Temporal Reasoning
Help the agent understand time:
- "Last week" calculations
- Event sequencing
- Knowledge decay

## 🔧 Development Setup

```bash
git clone https://github.com/AgnivaMahata/oreo-memory.git
cd oreo-memory
npm install
npm run build
```

## 📝 Pull Request Process

1. Fork the repo
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Make your changes
4. Run tests (`npm test`)
5. Commit with clear message (`git commit -m 'Add amazing feature'`)
6. Push (`git push origin feature/amazing-feature`)
7. Open a Pull Request

## 🐛 Bug Reports

Please include:
- Clawdbot version
- Node.js version
- Steps to reproduce
- Expected vs actual behavior
- Relevant logs

## 💡 Feature Requests

Open an issue with:
- Clear description of the feature
- Use case / motivation
- Possible implementation approach

## 📜 Code Style

- TypeScript with strict mode
- Clear variable names
- Comments for complex logic
- Keep functions small and focused

## 🙏 Attribution

If you implement ideas from research papers or other projects, please cite them in the code and update the README credits.

---

Questions? Open an issue or reach out!
