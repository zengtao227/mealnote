import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type ChangeEvent, type ReactNode } from "react";
import { shiftDay } from "@/lib/storage/local-day";
import type { SavedMeal } from "@/lib/storage/local-meal-storage";

interface MealHistoryProps {
  today: string;
  todayCount: number;
  day: string;
  meals: SavedMeal[];
  disabled: boolean;
  onDayChange: (day: string) => void;
  onRemove: (mealId: string) => Promise<void>;
}

export function MealHistory({
  today,
  todayCount,
  day,
  meals,
  disabled,
  onDayChange,
  onRemove,
}: MealHistoryProps): ReactNode {
  const [pendingRemovalId, setPendingRemovalId] = useState<string | undefined>();
  const [isRemoving, setIsRemoving] = useState<boolean>(false);
  const isBusy: boolean = disabled || isRemoving;

  async function confirmRemoval(mealId: string): Promise<void> {
    setIsRemoving(true);
    await onRemove(mealId);
    setIsRemoving(false);
  }

  return (
    <details className="today-meals">
      <summary>{todayCount > 0 ? `查看今天的 ${todayCount} 餐` : "查看饮食记录"}</summary>
      <div className="day-picker" role="group" aria-label="选择日期">
        <button className="icon-button" type="button" onClick={() => onDayChange(shiftDay(day, -1))} aria-label="前一天">
          <ChevronLeft size={18} />
        </button>
        <input
          type="date"
          aria-label="查看哪一天"
          value={day}
          max={today}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            if (event.target.value) {
              onDayChange(event.target.value);
            }
          }}
        />
        <button className="icon-button" type="button" onClick={() => onDayChange(shiftDay(day, 1))} disabled={day >= today} aria-label="后一天">
          <ChevronRight size={18} />
        </button>
      </div>
      {meals.length === 0 ? <p className="helper-copy">这一天没有记录。</p> : null}
      <ul>
        {meals.map((meal: SavedMeal) => (
          <li key={meal.id}>
            <details className="meal-entry">
              <summary>
                <strong>{meal.nutrition.items.map((item) => item.matched_profile_name).join("、")}</strong>
                <span>
                  {new Date(meal.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                  {" · 约 "}{meal.nutrition.totals.kcal} kcal
                </span>
              </summary>
              {meal.input_text.trim() ? <p>原话：{meal.input_text}</p> : null}
              {meal.nutrition.items.map((item, index: number) => (
                <p key={`${item.food_name}-${index}`}>
                  {item.matched_profile_name} {item.estimated_grams}g · 约 {item.nutrients.kcal} kcal
                </p>
              ))}
              <p>
                蛋白质 {meal.nutrition.totals.protein}g · 脂肪 {meal.nutrition.totals.fat}g · 碳水 {meal.nutrition.totals.carbs}g
              </p>
            </details>
            {pendingRemovalId === meal.id ? (
              <div className="removal-confirm" role="group" aria-label="确认删除这一餐">
                <button className="text-button danger" type="button" disabled={isBusy} onClick={() => void confirmRemoval(meal.id)}>确认删除</button>
                <button className="text-button" type="button" onClick={() => setPendingRemovalId(undefined)}>取消</button>
              </div>
            ) : (
              <button className="text-button danger" type="button" disabled={isBusy} onClick={() => setPendingRemovalId(meal.id)}>删除</button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
