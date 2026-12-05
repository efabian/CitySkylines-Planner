export interface EditorCommand {
  readonly label: string;
  execute(): void;
  undo(): void;
}

export interface CommandStackSnapshot {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undoCount: number;
  redoCount: number;
}

type StackListener = (snapshot: CommandStackSnapshot) => void;

/**
 * Bounded Undo/Redo command stack supporting compact delta commands
 * for terraforming, water sources, resource painting, and foliage sculpting.
 */
export class CommandStack {
  private readonly undoStack: EditorCommand[] = [];
  private readonly redoStack: EditorCommand[] = [];
  private readonly maxDepth: number;
  private readonly listeners = new Set<StackListener>();

  constructor(maxDepth = 40) {
    this.maxDepth = Math.max(1, maxDepth);
  }

  /**
   * Pushes an already-applied command onto the undo history (used for continuous brush strokes).
   */
  public record(command: EditorCommand): void {
    this.undoStack.push(command);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
    this.notify();
  }

  /**
   * Executes a command immediately and records it in the undo history.
   */
  public execute(command: EditorCommand): void {
    command.execute();
    this.record(command);
  }

  public undo(): EditorCommand | null {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    cmd.undo();
    this.redoStack.push(cmd);
    this.notify();
    return cmd;
  }

  public redo(): EditorCommand | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    cmd.execute();
    this.undoStack.push(cmd);
    this.notify();
    return cmd;
  }

  public clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.notify();
  }

  public getSnapshot(): CommandStackSnapshot {
    const topUndo = this.undoStack[this.undoStack.length - 1];
    const topRedo = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: topUndo ? topUndo.label : null,
      redoLabel: topRedo ? topRedo.label : null,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
    };
  }

  public subscribe(listener: StackListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
