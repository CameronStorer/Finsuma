import { useQuery } from '@tanstack/react-query';
import axios from 'axios';

export const GITHUB_RELEASES_URL =
    'https://api.github.com/repos/CameronStorer/satsuma-player/releases';
export const RELEASES_TO_FETCH = 30;

export interface GitHubRelease {
    body: null | string;
    name: null | string;
    prerelease: boolean;
    published_at: string;
    tag_name: string;
}

// Finsuma: releases from 1.3.0 on are tagged satsuma-vX.Y.Z (older ones vX.Y.Z), because the
// repo still carries Feishin's old vX.Y.Z tags.
export function parseVersionFromTag(tagName: string): string {
    return tagName.replace(/^(satsuma-)?v/, '');
}

export function toTag(version: string): string {
    const plain = parseVersionFromTag(version);
    const [major, minor] = plain.split('.').map(Number);
    return major > 1 || (major === 1 && minor >= 3) ? `satsuma-v${plain}` : `v${plain}`;
}

export const useGithubReleasesList = (perPage = RELEASES_TO_FETCH) => {
    return useQuery({
        queryFn: async () => {
            const response = await axios.get<GitHubRelease[]>(GITHUB_RELEASES_URL, {
                params: { per_page: perPage },
            });
            return response.data;
        },
        queryKey: ['github-releases-list', perPage],
        retry: 2,
    });
};

export const useGithubLatestRelease = (options?: {
    refetchInterval?: number;
    refetchIntervalInBackground?: boolean;
}) => {
    return useQuery({
        queryFn: async () => {
            const response = await axios.get<GitHubRelease>(`${GITHUB_RELEASES_URL}/latest`);
            return response.data;
        },
        queryKey: ['github-latest-release'],
        retry: 2,
        ...options,
    });
};
