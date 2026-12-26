from decimal import Decimal


def hourly_usd(rates, machine):
    whole_machine = (
        Decimal(rates[f"gpu_hour_cost_{machine['gpu'].lower()}"])
        + Decimal(rates["cpu_hour_cost"]) * machine["cpu"]
        + Decimal(rates["mem_gib_hour_cost"]) * machine["memoryMiB"] / 1024
    )
    dearest = max(Decimal(str(place["regionMultiplier"])) for place in machine["places"])
    return whole_machine * dearest


def most_it_can_cost(rates, machine, gpu_minutes):
    idle_minutes = Decimal(machine["scaledownSeconds"]) / 60 * len(machine["places"])
    minutes = Decimal(str(gpu_minutes)) + idle_minutes
    return hourly_usd(rates, machine) * minutes / 60


def refusal(used, planned, billed, cap):
    if billed > 0:
        return f"本月账单已经要自付 {billed:.2f} 美元，不开显卡"
    if used + planned > cap:
        return f"本月已用 {used:.2f} 美元，这次最多再用 {planned:.2f}，会超过 {cap} 美元，不开显卡"
    return None
