import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';

interface CachedAnalytics {
  data: any;
  cachedAt: number;
}

const ANALYTICS_CACHE_TTL_MS = 60 * 1000;
const analyticsCache = new Map<string, CachedAnalytics>();
const inFlightAnalytics = new Map<string, Promise<any>>();

export function invalidateAnalyticsCache() {
  analyticsCache.clear();
  inFlightAnalytics.clear();
}

@Injectable()
export class AnalyticsService {
  constructor(private prisma: PrismaService) {}

  async getDashboardStats(actor?: { role?: string; wilayah?: string | null }) {
    const isKeamanan = actor?.role === 'keamanan';
    const securityWilayah = isKeamanan ? actor?.wilayah || '__NONE__' : null;
    const cacheKey = isKeamanan ? `keamanan:${securityWilayah}` : 'all';

    const nowMs = Date.now();
    const cached = analyticsCache.get(cacheKey);
    if (cached && nowMs - cached.cachedAt < ANALYTICS_CACHE_TTL_MS) {
      return cached.data;
    }

    // Deduplicate concurrent cold-cache requests to prevent DB connection pool exhaustion
    const existingFlight = inFlightAnalytics.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = this.computeDashboardStats(isKeamanan, securityWilayah, cacheKey, nowMs)
      .finally(() => {
        inFlightAnalytics.delete(cacheKey);
      });
    inFlightAnalytics.set(cacheKey, promise);
    return promise;
  }

  private async computeDashboardStats(
    isKeamanan: boolean,
    securityWilayah: string | null,
    cacheKey: string,
    nowMs: number,
  ) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = new Date().toISOString().slice(0, 10);

    const packageWhere = isKeamanan ? { wilayah: securityWilayah! } : {};

    // Collapse package + student + operator counts into 1 single SQL query + 2 lightweight findMany
    const [statsRows, recentPackages, recentLogs] = await Promise.all([
      isKeamanan
        ? this.prisma.$queryRaw<any[]>(Prisma.sql`
            SELECT
              COUNT(*)::int AS "totalPackages",
              COUNT(*) FILTER (WHERE "type" = 'regular')::int AS "regularCount",
              COUNT(*) FILTER (WHERE "type" = 'jastip')::int AS "jastipCount",
              COUNT(*) FILTER (WHERE "status" = 'diterima_petugas')::int AS "petugasCount",
              COUNT(*) FILTER (WHERE "status" = 'diterima_pengurus')::int AS "pengurusCount",
              COUNT(*) FILTER (WHERE "status" IN ('telah_diantarkan', 'telah_diterima'))::int AS "deliveredCount",
              COUNT(*) FILTER (WHERE "status" = 'disita')::int AS "confiscatedCount",
              COUNT(*) FILTER (WHERE "status" = 'kadaluarsa')::int AS "expiredCount",
              COUNT(*) FILTER (WHERE "status" = 'dikembalikan')::int AS "returnedCount",
              COUNT(*) FILTER (WHERE "status" = 'paket_anonim')::int AS "anonymousCount",
              COUNT(*) FILTER (WHERE "created_at" >= ${today} OR "dateReceived" = ${todayStr})::int AS "todayIncoming",
              (SELECT COUNT(*)::int FROM "students") AS "studentCount",
              (SELECT COUNT(*)::int FROM "operators") AS "operatorCount"
            FROM "packages"
            WHERE "wilayah" = ${securityWilayah}
          `)
        : this.prisma.$queryRaw<any[]>(Prisma.sql`
            SELECT
              COUNT(*)::int AS "totalPackages",
              COUNT(*) FILTER (WHERE "type" = 'regular')::int AS "regularCount",
              COUNT(*) FILTER (WHERE "type" = 'jastip')::int AS "jastipCount",
              COUNT(*) FILTER (WHERE "status" = 'diterima_petugas')::int AS "petugasCount",
              COUNT(*) FILTER (WHERE "status" = 'diterima_pengurus')::int AS "pengurusCount",
              COUNT(*) FILTER (WHERE "status" IN ('telah_diantarkan', 'telah_diterima'))::int AS "deliveredCount",
              COUNT(*) FILTER (WHERE "status" = 'disita')::int AS "confiscatedCount",
              COUNT(*) FILTER (WHERE "status" = 'kadaluarsa')::int AS "expiredCount",
              COUNT(*) FILTER (WHERE "status" = 'dikembalikan')::int AS "returnedCount",
              COUNT(*) FILTER (WHERE "status" = 'paket_anonim')::int AS "anonymousCount",
              COUNT(*) FILTER (WHERE "created_at" >= ${today} OR "dateReceived" = ${todayStr})::int AS "todayIncoming",
              (SELECT COUNT(*)::int FROM "students") AS "studentCount",
              (SELECT COUNT(*)::int FROM "operators") AS "operatorCount"
            FROM "packages"
          `),
      this.prisma.package.findMany({
        where: packageWhere,
        take: 8,
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          trackingNumber: true,
          courier: true,
          recipientId: true,
          recipientName: true,
          asrama: true,
          wilayah: true,
          daerah: true,
          room: true,
          type: true,
          status: true,
          dateReceived: true,
          kondisi: true,
          notes: true,
          category: true,
          arrivalTime: true,
          rackLocation: true,
          receiverName: true,
          receiverTime: true,
          created_at: true,
          updated_at: true,
        },
      }),
      this.prisma.activityLog.findMany({
        take: 8,
        orderBy: { created_at: 'desc' },
      }),
    ]);

    const agg = statsRows[0] || {};
    const counts = agg;

    const totalPackages = Number(agg.totalPackages || 0);
    const regularCount = Number(agg.regularCount || 0);
    const jastipCount = Number(agg.jastipCount || 0);
    const petugasCount = Number(agg.petugasCount || 0);
    const pengurusCount = Number(agg.pengurusCount || 0);
    const deliveredCount = Number(agg.deliveredCount || 0);
    const confiscatedCount = Number(agg.confiscatedCount || 0);
    const expiredCount = Number(agg.expiredCount || 0);
    const returnedCount = Number(agg.returnedCount || 0);
    const anonymousCount = Number(agg.anonymousCount || 0);
    const todayIncoming = Number(agg.todayIncoming || 0);
    const studentCount = Number(counts.studentCount || 0);
    const operatorCount = Number(counts.operatorCount || 0);

    const activePackages = petugasCount + pengurusCount;

    const result = {
      kpi: {
        totalPackages,
        todayIncoming,
        activePackages,
        inPos: petugasCount,
        inAsrama: pengurusCount,
        delivered: deliveredCount,
        confiscated: confiscatedCount,
        expired: expiredCount,
        returnedRts: returnedCount,
        anonymous: anonymousCount,
        regular: regularCount,
        jastip: jastipCount,
        totalStudents: studentCount,
        totalOperators: operatorCount,
      },
      statusDistribution: {
        diterima_petugas: petugasCount,
        diterima_pengurus: pengurusCount,
        telah_diantarkan: deliveredCount,
        disita: confiscatedCount,
        kadaluarsa: expiredCount,
        dikembalikan: returnedCount,
        paket_anonim: anonymousCount,
      },
      recentPackages,
      recentLogs,
    };

    if (analyticsCache.size > 100) {
      analyticsCache.clear();
    }
    analyticsCache.set(cacheKey, { data: result, cachedAt: nowMs });

    return result;
  }
}
