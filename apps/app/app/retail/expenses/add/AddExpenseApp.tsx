"use client";

// /retail/expenses/add — owner Dec 9, 2026: no separate Add
// Expense page and no side info panel. This route opens the
// Expenses page with the Add Expense popup already open.
import ExpensesApp from "../ExpensesApp";

export default function AddExpenseApp() {
  return <ExpensesApp autoOpenAdd />;
}
