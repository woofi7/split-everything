using Shouldly;
using SplitEverything.Domain.Sync;

namespace SplitEverything.Tests.Domain;

public class SyncDigestTests
{
    [Fact]
    public void The_digest_matches_the_vector_the_app_checks_against()
    {
        var digest = SyncDigest.Of([
            SyncDigest.ExpenseLine(Guid.Parse("01a0649d-c4af-76a4-99b1-87f11aa97634"), 2, 13.33m),
            SyncDigest.SettlementLine(Guid.Parse("01a06497-935d-7fc1-9eae-9fb8fcdec515"), 5m),
            SyncDigest.ExpenseLine(Guid.Parse("01a06497-0000-7fc1-9eae-9fb8fcdec515"), 1, 40m),
        ]);

        digest.ShouldBe("c0cda8158cd078682e9e132416026bb07baf28a63c5b4fe67ce7f851800df947");
    }

    [Fact]
    public void An_empty_group_has_the_digest_of_nothing()
        => SyncDigest.Of([]).ShouldBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
}
