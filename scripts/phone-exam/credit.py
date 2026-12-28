from decimal import Decimal


def most_it_can_cost(
    rates: dict, prices: list[str], seconds: int, cpu: int = 2, gib: int = 16
) -> Decimal:
    unknown = set(prices) - set(rates)
    if unknown:
        raise SystemExit(f"价目表里没有 {sorted(unknown)}，有的是 {sorted(rates)}，不开显卡")
    hourly = (
        max(Decimal(rates[price]) for price in prices)
        + Decimal(rates["cpu_hour_cost"]) * cpu
        + Decimal(rates["mem_gib_hour_cost"]) * gib
    )
    return hourly * seconds / 3600


def refusal(used: Decimal, planned: Decimal, billed: Decimal, cap: Decimal) -> str | None:
    if billed > 0:
        return f"本月账单已经要自付 {billed:.2f} 美元，不开显卡"
    if used + planned > cap:
        return f"本月已用 {used:.2f} 美元，这次最多再用 {planned:.2f}，会超过 {cap} 美元，不开显卡"
    return None
