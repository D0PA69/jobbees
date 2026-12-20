import React from 'react';

export function handleTablistKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  itemCount: number,
  currentIndex: number,
  onSelectIndex: (index: number) => void
) {
  let nextIndex: number | null = null;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    nextIndex = (currentIndex + 1) % itemCount;
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    nextIndex = (currentIndex - 1 + itemCount) % itemCount;
  } else if (e.key === 'Home') {
    nextIndex = 0;
  } else if (e.key === 'End') {
    nextIndex = itemCount - 1;
  }

  if (nextIndex !== null) {
    e.preventDefault();
    onSelectIndex(nextIndex);
    const tabs = e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]');
    tabs[nextIndex]?.focus();
  }
}
