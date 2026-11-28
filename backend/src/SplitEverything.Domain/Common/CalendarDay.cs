namespace SplitEverything.Domain.Common;

public static class CalendarDay
{
    public static DateTimeOffset Of(DateTimeOffset when)
        => new(when.UtcDateTime.Date.AddHours(12), TimeSpan.Zero);
}
