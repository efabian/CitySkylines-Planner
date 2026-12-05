import { describe, expect, it } from 'vitest';
import { CommandStack } from '../src/core/commandStack';

describe('CommandStack undo/redo history', () => {
  it('executes, undoes, redoes, and clears redo branch on new edits', () => {
    const stack = new CommandStack(10);
    let value = 0;

    stack.execute({
      label: 'Add 5',
      execute: () => {
        value += 5;
      },
      undo: () => {
        value -= 5;
      },
    });
    expect(value).toBe(5);
    expect(stack.getSnapshot().canUndo).toBe(true);
    expect(stack.getSnapshot().canRedo).toBe(false);

    stack.execute({
      label: 'Add 3',
      execute: () => {
        value += 3;
      },
      undo: () => {
        value -= 3;
      },
    });
    expect(value).toBe(8);

    stack.undo();
    expect(value).toBe(5);
    expect(stack.getSnapshot().canRedo).toBe(true);
    expect(stack.getSnapshot().redoLabel).toBe('Add 3');

    stack.redo();
    expect(value).toBe(8);

    stack.undo();
    stack.execute({
      label: 'Set 20',
      execute: () => {
        value = 20;
      },
      undo: () => {
        value = 5;
      },
    });
    expect(value).toBe(20);
    expect(stack.getSnapshot().canRedo).toBe(false);
  });

  it('evicts oldest entries beyond maxDepth', () => {
    const stack = new CommandStack(3);
    for (let i = 1; i <= 5; i++) {
      stack.record({
        label: `Step ${i}`,
        execute: () => undefined,
        undo: () => undefined,
      });
    }
    const snap = stack.getSnapshot();
    expect(snap.undoCount).toBe(3);
    expect(snap.undoLabel).toBe('Step 5');
  });
});
