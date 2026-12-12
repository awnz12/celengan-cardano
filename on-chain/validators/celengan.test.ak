//// Celengan goal-savings tests over the library vesting math.
//// A goal: 50 ADA locked at t=0, target date t=100, recovery t=130
//// (target + grace). The pot must never release early beyond the
//// linear slice, and must be fully claimable at the target date.

use contracts_library/vesting/linear.{vested_quantity}

const goal_total = 50_000_000

test celengan_nothing_vested_at_lock() {
  vested_quantity(goal_total, 0, 100, 0) == 0
}

test celengan_nothing_vested_before_start() {
  vested_quantity(goal_total, 100, 200, 50) == 0
}

test celengan_half_vested_at_midpoint() {
  vested_quantity(goal_total, 0, 100, 50) == 25_000_000
}

test celengan_floored_never_over_releases() {
  // 1/3 through: floor(50_000_000 / 3) — never rounds up.
  vested_quantity(goal_total, 0, 3, 1) == 16_666_666
}

test celengan_fully_vested_at_target_date() {
  vested_quantity(goal_total, 0, 100, 100) == goal_total
}

test celengan_fully_vested_after_target_date() {
  vested_quantity(goal_total, 0, 100, 130) == goal_total
}

test celengan_monotonic_in_time() {
  let a = vested_quantity(goal_total, 0, 100, 10)
  let b = vested_quantity(goal_total, 0, 100, 60)
  let c = vested_quantity(goal_total, 0, 100, 99)
  a < b && b < c && c < goal_total
}
