using Shouldly;
using SplitEverything.Domain.Common;

namespace SplitEverything.Tests.Domain;

public class CalendarDayTests
{
    [Theory]
    [InlineData("2026-11-02T12:00:00Z", "2026-11-02T12:00:00+00:00")]
    [InlineData("2026-11-02T00:00:00Z", "2026-11-02T12:00:00+00:00")]
    [InlineData("2026-11-02T23:59:59Z", "2026-11-02T12:00:00+00:00")]
    [InlineData("2026-11-02T23:30:00+13:00", "2026-11-02T12:00:00+00:00")]
    public void A_date_is_kept_as_noon_utc_on_its_day(string given, string expected)
        => CalendarDay.Of(DateTimeOffset.Parse(given)).ShouldBe(DateTimeOffset.Parse(expected));
}
