// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { CardList, formatDayHeader } from '../components/mobile/card-list';

afterEach(cleanup);

type Item = { id: string; day: string; name: string };
const cardFor = (i: Item) => ({ key: i.id, title: i.name, amount: `$${i.id}`, detail: `detail ${i.id}` });

it('renders one group header per date, in order, with its cards beneath', () => {
  const items: Item[] = [
    { id: '1', day: 'Fri 29 May', name: 'Alpha' },
    { id: '2', day: 'Fri 29 May', name: 'Beta' },
    { id: '3', day: 'Thu 28 May', name: 'Gamma' },
  ];
  render(<CardList items={items} cardFor={cardFor} groupBy={(i) => i.day} empty="nothing" />);
  const headings = screen.getAllByRole('heading').map((h) => h.textContent);
  expect(headings).toEqual(['Fri 29 May', 'Thu 28 May']);
  const cards = screen.getAllByRole('listitem').filter((li) => li.textContent?.includes('detail'));
  expect(cards.map((c) => within(c).getByText(/Alpha|Beta|Gamma/).textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
  expect(screen.getByText('Alpha').closest('li')).toHaveTextContent('$1');
  expect(screen.getByText('Alpha').closest('li')).toHaveTextContent('detail 1');
});

it('renders empty when there are no items', () => {
  render(<CardList items={[]} cardFor={cardFor} empty={<p>nothing here</p>} />);
  expect(screen.getByText('nothing here')).toBeVisible();
  expect(screen.queryByRole('list')).toBeNull();
});

it('formats day headers in English using UTC', () => {
  expect(formatDayHeader('2026-05-28')).toBe('Thu 28 May');
});
